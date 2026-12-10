// Triggers a Render deploy of the current commit for each service and waits until every deploy is live
// (architecture §14.2a; CI stage 7). Inputs, from the `staging` GitHub environment:
//   HOOKS           the services' deploy hook URLs, one per line (https://api.render.com/deploy/srv-…?key=…)
//   RENDER_API_KEY  to read the deploy status
//   GITHUB_SHA      the commit to deploy (set by GitHub Actions)
// Hook URLs and the key are secrets: nothing here prints them.
import { setTimeout as sleep } from 'node:timers/promises';

const TIMEOUT_MS = 25 * 60_000;
const POLL_MS = 15_000;
const FAILED = new Set([
  'build_failed',
  'update_failed',
  'canceled',
  'deactivated',
  'pre_deploy_failed',
]);

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') throw new Error(`${name} is not set`);
  return value.trim();
}

const hooks = required('HOOKS')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '');
const apiKey = required('RENDER_API_KEY');
const sha = required('GITHUB_SHA');

async function trigger(hook: string): Promise<{ serviceId: string; deployId: string }> {
  const url = new URL(hook);
  const serviceId = url.pathname.split('/').pop() ?? '';
  if (!serviceId.startsWith('srv-'))
    throw new Error('a deploy hook URL does not name a service (srv-…)');
  url.searchParams.set('ref', sha);
  const res = await fetch(url, { method: 'POST' });
  if (!res.ok) throw new Error(`${serviceId}: deploy hook answered HTTP ${String(res.status)}`);
  const body = (await res.json()) as { deploy?: { id?: string } };
  const deployId = body.deploy?.id;
  if (deployId === undefined) throw new Error(`${serviceId}: deploy hook returned no deploy id`);
  return { serviceId, deployId };
}

async function status(serviceId: string, deployId: string): Promise<string> {
  const res = await fetch(`https://api.render.com/v1/services/${serviceId}/deploys/${deployId}`, {
    headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`${serviceId}: deploy status answered HTTP ${String(res.status)}`);
  const body = (await res.json()) as { status?: string };
  return body.status ?? 'unknown';
}

const deploys = await Promise.all(hooks.map(trigger));
process.stdout.write(`triggered ${String(deploys.length)} deploy(s) of ${sha.slice(0, 7)}\n`);

const deadline = Date.now() + TIMEOUT_MS;
const pending = new Map(deploys.map((d) => [d.serviceId, d.deployId]));
while (pending.size > 0) {
  if (Date.now() > deadline)
    throw new Error(`not live after 25 minutes: ${[...pending.keys()].join(', ')}`);
  await sleep(POLL_MS);
  for (const [serviceId, deployId] of pending) {
    const state = await status(serviceId, deployId);
    if (state === 'live') {
      process.stdout.write(`${serviceId}: live\n`);
      pending.delete(serviceId);
    } else if (FAILED.has(state)) {
      throw new Error(`${serviceId}: deploy ${deployId} ended as ${state}`);
    }
  }
}
