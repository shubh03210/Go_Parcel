// JavaScript budget check (TRD TD-13: ≤ 170 KB compressed on handover and recipient pages; Plan P1-18).
// Starts the production build, loads each route listed in bundle-budget.json, and sums the gzip size of
// every script a current browser loads on first paint (external files and inline scripts; `noModule`
// polyfills excluded). Fails when a route is over its budget. Run after `next build`: `pnpm --filter @goparcel/web bundle:budget`.
import { type ChildProcess, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

interface Budget {
  /** Kilobytes (1 KB = 1024 bytes), gzip level 9. */
  readonly routes: Readonly<Record<string, number>>;
}

const webDir = resolve(import.meta.dirname, '..');
const budget = JSON.parse(readFileSync(resolve(webDir, 'bundle-budget.json'), 'utf8')) as Budget;
const port = Number(process.env['BUDGET_PORT'] ?? 3999);
const base = `http://127.0.0.1:${String(port)}`;

const gz = (data: Uint8Array | string): number => gzipSync(data, { level: 9 }).length;

async function waitForServer(server: ChildProcess): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null)
      throw new Error(`next start exited with ${String(server.exitCode)}`);
    try {
      await fetch(base);
      return;
    } catch {
      await sleep(500);
    }
  }
  throw new Error('next start did not answer within 30 s');
}

async function measure(route: string): Promise<{ bytes: number; files: number }> {
  const res = await fetch(new URL(route, base));
  if (!res.ok) throw new Error(`${route}: HTTP ${String(res.status)}`);
  const html = await res.text();
  // `noModule` scripts are polyfills for browsers without ES modules; current browsers never download them.
  const external = new Set(
    [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)]
      .filter((m) => !/\bnomodule\b/i.test(m[0]))
      .map((m) => m[1] ?? ''),
  );
  const inline = [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1] ?? '')
    .filter((code) => code.length > 0);
  let bytes = inline.length > 0 ? gz(inline.join('\n')) : 0;
  for (const src of external) {
    const file = await fetch(new URL(src, base));
    if (!file.ok) throw new Error(`${route}: ${src} HTTP ${String(file.status)}`);
    bytes += gz(new Uint8Array(await file.arrayBuffer()));
  }
  return { bytes, files: external.size };
}

const server = spawn('pnpm', ['exec', 'next', 'start', '--port', String(port)], {
  cwd: webDir,
  env: { APP_ENV: 'ci', APP_STAGE: 'alpha', ...process.env, NODE_ENV: 'production' },
  stdio: ['ignore', 'ignore', 'inherit'],
});

let failed = false;
try {
  await waitForServer(server);
  for (const [route, limitKb] of Object.entries(budget.routes)) {
    const { bytes, files } = await measure(route);
    const kb = bytes / 1024;
    const over = kb > limitKb;
    failed ||= over;
    process.stdout.write(
      `${over ? 'OVER' : 'ok  '} ${route.padEnd(30)} ${kb.toFixed(1).padStart(7)} KB of ${String(limitKb)} KB (${String(files)} files)\n`,
    );
  }
} catch (error) {
  failed = true;
  process.stderr.write(
    `bundle budget: ${error instanceof Error ? error.message : String(error)}\n`,
  );
} finally {
  server.kill('SIGTERM');
}
process.exitCode = failed ? 1 : 0;
