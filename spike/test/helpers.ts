import { v7 as uuidv7 } from 'uuid';

// Local Docker database by default (local-only passwords from sql/roles.sql).
// Set SPIKE_*_URL (e.g. from .env.remote) to run the same suite against the Supabase dev project.
export const OWNER_URL = process.env.SPIKE_OWNER_URL ?? 'postgresql://spike_owner:owner-local-only@localhost:54329/postgres';
export const API_URL = process.env.SPIKE_API_URL ?? 'postgresql://api_rw:api-local-only@localhost:54329/postgres';
export const WORKER_URL = process.env.SPIKE_WORKER_URL ?? 'postgresql://worker_rw:worker-local-only@localhost:54329/postgres';

export const newId = () => uuidv7();

export function p95(samples: number[]): number {
  const s = [...samples].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]!;
}
