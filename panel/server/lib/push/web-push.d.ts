// web-push 4 ships no types and `@types/web-push` describes v3. Only what the panel uses.
declare module "web-push" {
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
}
