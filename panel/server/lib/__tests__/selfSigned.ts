import { createHash, generateKeyPairSync, sign } from "node:crypto";

/**
 * A self-signed certificate made in memory: no `openssl` to install and no key on disk. Node can
 * sign but not issue one, so this writes the few DER fields itself. It names nobody, which is
 * enough where verification is off or replaced by a pin.
 */
export function selfSigned() {
  const der = (tag: number, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    // Long form from 128 bytes on; nothing here reaches 256.
    return Buffer.concat([Buffer.from(body.length < 128 ? [tag, body.length] : [tag, 0x81, body.length]), body]);
  };
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const algorithm = der(0x30, der(0x06, Buffer.from([0x2b, 0x65, 0x70]))); // Ed25519, 1.3.101.112
  const nobody = der(0x30);
  const validity = der(0x30, ...["200101000000Z", "491231235959Z"].map((time) => der(0x17, Buffer.from(time))));
  const spki = publicKey.export({ type: "spki", format: "der" });
  const unsigned = der(0x30, der(0x02, Buffer.from([1])), algorithm, nobody, validity, nobody, spki);
  const signature = der(0x03, Buffer.from([0]), sign(null, unsigned, privateKey));
  const cert = der(0x30, unsigned, algorithm, signature).toString("base64");
  return {
    /** SHA-256 of the public key (SPKI), base64. */
    pin: createHash("sha256").update(spki).digest("base64"),
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
    cert: `-----BEGIN CERTIFICATE-----\n${cert}\n-----END CERTIFICATE-----\n`,
  };
}
