// Spike roles on the Supabase dev project (arch §10.6), with random passwords.
// Usage (from ~/Go_Parcel/spike):  node remote-roles.cjs setup | teardown
// setup writes spike/.env.remote (mode 600, ignored by git) with SPIKE_*_URL for the tests.
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Client } = require(process.cwd() + '/node_modules/pg');

const env = Object.fromEntries(fs.readFileSync('../.env', 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l))
  .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]; }));
const admin = new URL(env.DATABASE_URL);
const ref = decodeURIComponent(admin.username).split('.')[1];
const ca = fs.readFileSync('certs/supabase-prod-ca-2021.crt', 'utf8');
const urlFor = (role, pw) =>
  `postgresql://${role}.${ref}:${encodeURIComponent(pw)}@${admin.host}/postgres?sslmode=verify-full`;
const connect = async (url) => {
  const c = new Client({ connectionString: url.replace(/[?&]sslmode=[^&]*/, ''), ssl: { ca, rejectUnauthorized: true } });
  await c.connect();
  return c;
};

async function setup() {
  const pw = { spike_owner: crypto.randomBytes(24).toString('base64url'), api_rw: crypto.randomBytes(24).toString('base64url'), worker_rw: crypto.randomBytes(24).toString('base64url') };
  const a = await connect(env.DATABASE_URL);
  for (const [role, p] of Object.entries(pw)) {
    const exists = (await a.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount;
    await a.query(`${exists ? 'ALTER' : 'CREATE'} ROLE ${role} LOGIN PASSWORD ${a.escapeLiteral(p)}`);
    await a.query(`ALTER ROLE ${role} SET search_path = app`);
  }
  await a.query('GRANT CREATE, CONNECT ON DATABASE postgres TO spike_owner');
  await a.end();

  const o = await connect(urlFor('spike_owner', pw.spike_owner));
  for (const s of [
    'CREATE SCHEMA IF NOT EXISTS app', 'CREATE SCHEMA IF NOT EXISTS pgboss',
    'GRANT USAGE ON SCHEMA app TO api_rw, worker_rw', 'GRANT USAGE ON SCHEMA pgboss TO worker_rw',
    'ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO api_rw, worker_rw',
    'ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO worker_rw',
    'ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT USAGE, SELECT ON SEQUENCES TO worker_rw',
    'ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT EXECUTE ON FUNCTIONS TO worker_rw',
  ]) await o.query(s);
  await o.end();

  fs.writeFileSync('.env.remote', [
    `SPIKE_OWNER_URL=${urlFor('spike_owner', pw.spike_owner)}`,
    `SPIKE_API_URL=${urlFor('api_rw', pw.api_rw)}`,
    `SPIKE_WORKER_URL=${urlFor('worker_rw', pw.worker_rw)}`, '',
  ].join('\n'), { mode: 0o600 });
  console.log(`roles ready on project ${ref.slice(0, 4)}…; wrote .env.remote`);
}

async function teardown() {
  const a = await connect(env.DATABASE_URL);
  for (const s of ['DROP SCHEMA IF EXISTS app CASCADE', 'DROP SCHEMA IF EXISTS pgboss CASCADE']) {
    // Schemas are owned by spike_owner; postgres may drop them through its ADMIN option on the role.
    await a.query(`SET ROLE spike_owner`).catch(() => {});
    await a.query(s);
    await a.query('RESET ROLE');
  }
  await a.query('REVOKE ALL ON DATABASE postgres FROM spike_owner').catch(() => {});
  for (const r of ['api_rw', 'worker_rw', 'spike_owner']) await a.query(`DROP ROLE IF EXISTS ${r}`);
  await a.end();
  fs.rmSync('.env.remote', { force: true });
  console.log('spike schemas and roles removed');
}

(process.argv[2] === 'teardown' ? teardown : setup)().catch((e) => { console.error('ERROR', e.code ?? '', e.message); process.exit(1); });
