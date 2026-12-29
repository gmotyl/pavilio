import { Router, type Request, type Response, type NextFunction } from "express";
import { getConfig } from "../config.js";
import {
  detectTailscale,
  enableServe,
  disableServe,
  type TailscaleState,
} from "../lib/tailscale.js";
import { ensureToken, rotateToken, getCurrentToken } from "../lib/mobile-auth.js";
import { detectLanIp, isWsl, getWslVmIp } from "../lib/lan.js";
import { rebindPanel, getCurrentBindHost } from "../lib/panel-listener.js";
import { detectHostPlatform, type HostPlatform } from "../lib/host-platform.js";
import { isTrustedLocalRequest } from "../lib/trusted-request.js";

const router = Router();

type LanChannel =
  | { state: "on"; lanIp: string; url: string; qrUrl: string }
  | { state: "off"; lanIp: string | null };

interface HostInfo {
  wsl: boolean;
  wslVmIp: string | null;
  platform: HostPlatform;
}

interface MobileAccessResponse {
  tailscale: TailscaleState & { qrUrl?: string };
  lan: LanChannel;
  host: HostInfo;
}

// These actions hand out the pairing token and reroute the panel, so a paired session is not
// enough. `tailscale serve` also connects from loopback, so the peer address alone proves nothing.
function trustedLocalOnly(req: Request, res: Response, next: NextFunction) {
  if (isTrustedLocalRequest(req)) return next();
  return res.status(403).json({ error: "loopback only" });
}

router.use(trustedLocalOnly);

function withTailscaleQr(state: TailscaleState): TailscaleState & { qrUrl?: string } {
  const token = getCurrentToken();
  if (state.state === "on" && token) {
    return { ...state, qrUrl: `${state.url}/#mt=${token}` };
  }
  return state;
}

function buildLanChannel(port: number): LanChannel {
  const lanIp = detectLanIp();
  const bindHost = getCurrentBindHost();
  if (bindHost === "0.0.0.0" && lanIp) {
    const token = getCurrentToken();
    const url = `http://${lanIp}:${port}`;
    const qrUrl = token ? `${url}/#mt=${token}` : url;
    return { state: "on", lanIp, url, qrUrl };
  }
  return { state: "off", lanIp };
}

function buildHostInfo(): HostInfo {
  return { wsl: isWsl(), wslVmIp: getWslVmIp(), platform: detectHostPlatform() };
}

// `?fresh=1` bypasses the detection TTL. The modal's recheck buttons must
// reflect a change the user just made in a terminal, not a snapshot taken
// up to one poll window ago; the interval poll leaves it off.
function wantsFresh(req: Request): boolean {
  const { fresh } = req.query;
  return fresh === "1" || fresh === "true";
}

async function buildResponse(
  port: number,
  fresh = false,
): Promise<MobileAccessResponse> {
  const tailscale = withTailscaleQr(
    fresh ? await detectTailscale(port, { fresh: true }) : await detectTailscale(port),
  );
  const lan = buildLanChannel(port);
  return { tailscale, lan, host: buildHostInfo() };
}

router.get("/status", async (req, res) => {
  const { port } = getConfig();
  res.json(await buildResponse(port, wantsFresh(req)));
});

router.post("/enable", async (_req, res) => {
  const { port } = getConfig();
  // Preserve the existing pairing token across toggle cycles; only mint
  // one when there isn't a token yet. Users rotate explicitly via /rotate.
  await ensureToken();
  const ts = withTailscaleQr(await enableServe(port));
  const lan = buildLanChannel(port);
  res.json({ tailscale: ts, lan, host: buildHostInfo() });
});

router.post("/disable", async (_req, res) => {
  const { port } = getConfig();
  // Leave the token in place so re-enabling keeps the same QR code paired.
  // To invalidate paired devices, the user explicitly rotates.
  const ts = withTailscaleQr(await disableServe(port));
  const lan = buildLanChannel(port);
  res.json({ tailscale: ts, lan, host: buildHostInfo() });
});

router.post("/rotate", async (_req, res) => {
  const { port } = getConfig();
  await rotateToken();
  res.json(await buildResponse(port));
});

router.post("/lan/enable", async (_req, res) => {
  const { port } = getConfig();
  const lanIp = detectLanIp();
  if (!lanIp) {
    const tailscale = withTailscaleQr(await detectTailscale(port));
    return res.json({
      tailscale,
      lan: { state: "off", lanIp: null },
      host: buildHostInfo(),
    });
  }
  // First-enable may race with a Tailscale that's never been turned on —
  // make sure a pairing token exists so qrUrl carries `#mt=<token>`.
  await ensureToken();
  try {
    await rebindPanel("0.0.0.0");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const tailscale = withTailscaleQr(await detectTailscale(port));
    return res.status(500).json({
      tailscale,
      lan: { state: "off", lanIp },
      host: buildHostInfo(),
      error: message,
    });
  }
  res.json(await buildResponse(port));
});

router.post("/lan/disable", async (_req, res) => {
  const { port } = getConfig();
  try {
    await rebindPanel("127.0.0.1");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const tailscale = withTailscaleQr(await detectTailscale(port));
    return res.status(500).json({
      tailscale,
      lan: { state: "off", lanIp: detectLanIp() },
      host: buildHostInfo(),
      error: message,
    });
  }
  res.json(await buildResponse(port));
});

export default router;
