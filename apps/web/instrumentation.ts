// Runs once when the Next.js server starts (TRD §6): the web app refuses to start on a missing or
// invalid variable. Values are never printed.
import { parseEnv, webEnvSchema } from '@goparcel/contracts';

export function register(): void {
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;
  parseEnv(webEnvSchema, process.env, 'web');
}
