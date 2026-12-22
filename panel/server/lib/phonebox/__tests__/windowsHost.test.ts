import { beforeEach, describe, expect, it } from "vitest";
import { resetWslGatewayCache } from "../../lan";
import { detectedHost, forgetDetectedHost } from "../windowsHost";

const HEADER = "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n";
/** A default route through 192.0.2.<last>; the gateway is little-endian hex. */
const route = (last: number) =>
  `${HEADER}eth0\t00000000\t${last.toString(16).padStart(2, "0")}0200C0\t0003\t0\t0\t0\t00000000\t0\t0\t0\n`;

beforeEach(() => resetWslGatewayCache());

describe("the detected PhoneBox host", () => {
  it("an empty host is the WSL gateway", () => {
    expect(detectedHost(() => route(1), () => true)).toBe("192.0.2.1");
  });

  it("is kept until it is forgotten", () => {
    expect(detectedHost(() => route(1), () => true)).toBe("192.0.2.1");
    expect(detectedHost(() => route(9), () => true)).toBe("192.0.2.1");
    forgetDetectedHost();
    expect(detectedHost(() => route(9), () => true)).toBe("192.0.2.9");
  });

  it("is this machine outside WSL, and in WSL without a default route", () => {
    expect(detectedHost(() => route(1), () => false)).toBe("127.0.0.1");
    expect(detectedHost(() => HEADER, () => true)).toBe("127.0.0.1");
  });
});
