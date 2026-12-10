// Startup environment check (TRD §6): each process validates its variables before Nest starts and exits
// with a list of problems (names and rules only, never values) instead of failing later at first use.
import {
  type ApiEnv,
  EnvError,
  type WorkerEnv,
  apiEnvSchema,
  parseEnv,
  workerEnvSchema,
} from '@goparcel/contracts';

function orExit<T>(load: () => T): T {
  try {
    return load();
  } catch (error) {
    if (error instanceof EnvError) {
      process.stderr.write(`${error.message}\nSee .env.example for every variable.\n`);
      process.exit(1);
    }
    throw error;
  }
}

export const loadApiEnv = (source: NodeJS.ProcessEnv = process.env): ApiEnv =>
  orExit(() => parseEnv(apiEnvSchema, source, 'api'));

export const loadWorkerEnv = (source: NodeJS.ProcessEnv = process.env): WorkerEnv =>
  orExit(() => parseEnv(workerEnvSchema, source, 'worker'));
