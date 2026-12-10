# shared/

Code that both the browser (`src/`) and the panel server (`server/`) compile against: the API
contract for each route family under `shared/api/` (zod request schemas and response interfaces)
and the few pure modules those contracts need. Because both sides depend on it, a production file
here may import only siblings under `shared/` and the `zod` package — never `src/`, `server/`, a
node built-in or any other package. `shared/__tests__/importDirection.guard.test.ts` enforces
this.
