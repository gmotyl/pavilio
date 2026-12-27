import { spawn, type ChildProcess } from "node:child_process";

const ERROR_LOG_INTERVAL_MS = 60 * 60_000;

/**
 * Holds a system (1) and an execution (3) power request, says `held`, and ends when its standard
 * input closes. Windows drops the requests with the process, so the hold cannot outlive the panel.
 */
const HELPER_SCRIPT = `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Power {
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct Reason { public uint Version; public uint Flags; [MarshalAs(UnmanagedType.LPWStr)] public string Text; public IntPtr Unused1; public IntPtr Unused2; }
 [DllImport("kernel32.dll",SetLastError=true)] public static extern IntPtr PowerCreateRequest(ref Reason r);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool PowerSetRequest(IntPtr h,int type);
}
'@
$r=New-Object Power+Reason; $r.Version=0; $r.Flags=1; $r.Text='Pavilio: agents are working'
$h=[Power]::PowerCreateRequest([ref]$r)
if ([Power]::PowerSetRequest($h,1) -and [Power]::PowerSetRequest($h,3)) { [Console]::Out.WriteLine('held'); [Console]::Out.Flush() } else { exit 1 }
[void][Console]::In.ReadToEnd()
`;

export function startWindowsHelper(): ChildProcess {
  const encoded = Buffer.from(HELPER_SCRIPT, "utf16le").toString("base64");
  return spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
    stdio: ["pipe", "pipe", "ignore"],
  });
}

export interface SleepHoldDeps {
  startHelper(): ChildProcess;
  now(): number;
  log(msg: string): void;
}

export interface SleepHold {
  /** Starts the helper unless one runs or is starting. */
  acquire(): void;
  release(): void;
}

export function createSleepHold(deps: SleepHoldDeps): SleepHold {
  let helper: ChildProcess | null = null;
  let lastErrorLogAt: number | null = null;

  const failed = (reason: string) => {
    const now = deps.now();
    if (lastErrorLogAt !== null && now - lastErrorLogAt < ERROR_LOG_INTERVAL_MS) return;
    lastErrorLogAt = now;
    deps.log(`cannot hold off sleep: ${reason}`);
  };

  return {
    acquire() {
      if (helper) return;
      let child: ChildProcess;
      try {
        child = deps.startHelper();
      } catch (err) {
        failed((err as Error).message);
        return;
      }
      helper = child;
      let output = "";
      const ended = (reason: string) => {
        if (helper !== child) return; // released, or already reported by the other event
        helper = null;
        if (!output.includes("held")) failed(reason);
      };
      child.on("error", (err) => ended(err.message));
      // `close`, not `exit`: only then has all output arrived.
      child.on("close", (code) => ended(`the helper ended with code ${code}`));
      child.stdout?.on("data", (chunk) => {
        output += chunk;
      });
      // A dying helper breaks its pipes; its end is handled above.
      child.stdin?.on("error", () => {});
      child.stdout?.on("error", () => {});
    },
    release() {
      const child = helper;
      helper = null;
      child?.stdin?.end();
    },
  };
}
