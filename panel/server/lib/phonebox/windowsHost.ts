import { getWslHostGatewayIp, resetWslGatewayCache } from "../lan.js";

/**
 * Where PhoneBox runs when no address is set: the Windows host as WSL sees it, else this machine.
 * Kept until `forgetDetectedHost`. The parameters are those of `getWslHostGatewayIp`, for tests.
 */
export function detectedHost(...source: Parameters<typeof getWslHostGatewayIp>): string {
  return getWslHostGatewayIp(...source) ?? "127.0.0.1";
}

/** After a failed send: Windows may have given WSL another gateway. */
export function forgetDetectedHost(): void {
  resetWslGatewayCache();
}
