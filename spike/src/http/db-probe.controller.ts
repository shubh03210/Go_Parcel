// P0-04: measures the database from wherever the API runs (Render now, ECS in P10-00a).
// GET /db/probe  with header  x-spike-token: <SPIKE_PROBE_TOKEN>
// Returns: server version, round trip, one accept transaction, and the 100-way contended accept (test (d)).
// Disabled (404) unless SPIKE_PROBE_TOKEN and SPIKE_API_URL are set.
import { Controller, Get, Headers, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import pg from 'pg';

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const p95 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1]!;
const ms = (n: number) => Math.round(n);

@Controller('db')
export class DbProbeController {
  @Get('probe')
  async probe(@Headers('x-spike-token') token?: string) {
    const expected = process.env.SPIKE_PROBE_TOKEN;
    const url = process.env.SPIKE_API_URL;
    if (!expected || !url) throw new NotFoundException();
    const a = Buffer.from(token ?? ''), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException();

    const ssl = { ca: readFileSync(join(__dirname, '..', '..', 'certs', 'supabase-prod-ca-2021.crt'), 'utf8'), rejectUnauthorized: true };
    const pool = new pg.Pool({ connectionString: url.replace(/[?&]sslmode=[^&]*/, ''), ssl, max: 10 });
    try {
      const version = (await pool.query<{ v: string }>("SELECT current_setting('server_version') AS v")).rows[0]!.v;
      const rtt: number[] = [];
      for (let i = 0; i < 20; i++) { const t = performance.now(); await pool.query('SELECT 1'); rtt.push(performance.now() - t); }

      const accept = async (tripId: string) => {
        const c = await pool.connect();
        const t = performance.now();
        try {
          await c.query('BEGIN');
          await c.query('SELECT id FROM app.spk_trip WHERE id = $1 FOR UPDATE', [tripId]);
          const r = await c.query('UPDATE app.spk_trip SET reserved = reserved + 1 WHERE id = $1 AND reserved < capacity RETURNING reserved', [tripId]);
          if (r.rowCount) await c.query("INSERT INTO app.spk_booking (id, trip_id, status) VALUES (gen_random_uuid(), $1, 'ACCEPTED')", [tripId]);
          await c.query('COMMIT');
          return { ok: (r.rowCount ?? 0) > 0, ms: performance.now() - t };
        } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
      };

      const single = (await pool.query<{ id: string }>('INSERT INTO app.spk_trip (id, capacity) VALUES (gen_random_uuid(), 1000) RETURNING id')).rows[0]!.id;
      const one: number[] = [];
      for (let i = 0; i < 5; i++) one.push((await accept(single)).ms);

      const contended = (await pool.query<{ id: string }>('INSERT INTO app.spk_trip (id, capacity) VALUES (gen_random_uuid(), 10) RETURNING id')).rows[0]!.id;
      const results = await Promise.all(Array.from({ length: 100 }, () => accept(contended)));
      const reserved = (await pool.query<{ reserved: number }>('SELECT reserved FROM app.spk_trip WHERE id = $1', [contended])).rows[0]!.reserved;

      for (const id of [single, contended]) {
        await pool.query('DELETE FROM app.spk_booking WHERE trip_id = $1', [id]);
        await pool.query('DELETE FROM app.spk_trip WHERE id = $1', [id]);
      }
      return {
        region: process.env.RENDER_REGION ?? 'unknown',
        serverVersion: version,
        roundTripMs: { median: ms(median(rtt)), min: ms(Math.min(...rtt)) },
        singleAcceptMs: { median: ms(median(one)) },
        contended100: { accepted: results.filter((r) => r.ok).length, reserved, p95Ms: ms(p95(results.map((r) => r.ms))), maxMs: ms(Math.max(...results.map((r) => r.ms))) },
      };
    } finally {
      await pool.end();
    }
  }
}
