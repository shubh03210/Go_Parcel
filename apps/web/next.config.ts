import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { withSerwist } from '@serwist/turbopack';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

// Next reads .env files only from apps/web; local development keeps one .env at the repository root.
// Variables already set (Render, CI) are never overridden, and deployments have no such file.
const rootEnv = resolve(import.meta.dirname, '../../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

// Host routing and the /api/v1 proxy are in proxy.ts (architecture §9.4).
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The Docker image runs the standalone server: apps/web/Dockerfile builds with NEXT_OUTPUT=standalone.
  // Elsewhere (pnpm dev, CI smoke, bundle budget) `next start` serves the normal build. Tracing starts at
  // the monorepo root so workspace packages are included.
  ...(process.env['NEXT_OUTPUT'] === 'standalone' ? { output: 'standalone' as const } : {}),
  outputFileTracingRoot: resolve(import.meta.dirname, '../..'),
};

const withNextIntl = createNextIntlPlugin('./i18n/request.ts');

// Serwist (TD-11): static-asset-only service worker, served by app/serwist/[path]/route.ts.
export default withSerwist(withNextIntl(nextConfig));
