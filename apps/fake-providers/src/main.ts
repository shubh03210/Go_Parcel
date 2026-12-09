// Entry point: `node src/main.ts` (Node 26 strips the types; no build step).
import { createFakeProviderServer } from './server.ts';

const port = Number(process.env['PORT'] ?? 4010);
const server = createFakeProviderServer();

server.listen(port, '0.0.0.0', () => {
  process.stdout.write(`fake-providers listening on :${String(port)}\n`);
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
  });
}
