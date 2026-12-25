// The argument check of the server entries (index.ts, dev.ts), imported for its
// side effect. It has to be their first import: a module's imports are evaluated
// before its own body, so only from there does it exit before config, auth state,
// preferences or vite are evaluated. For the same reason it imports nothing from
// the panel. `scripts/panel` applies the same rules to its own arguments.
export {};

const USAGE = `Usage: pnpm start|dev   (in panel/)
  --help, -h   show this help
Set PANEL_PORT to choose the port.
`;

// pnpm 10 forwards a bare `--` literally (`pnpm start -- --help`).
const args = process.argv.slice(2).filter((arg) => arg !== "--");

if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(USAGE);
  process.exit(0);
}

if (args.length > 0) {
  process.stderr.write(`panel: unknown argument '${args[0]}'\n${USAGE}`);
  process.exit(64);
}
