// Prints server versions only (no data, no credentials).
const fs = require('fs'); const { Client } = require('pg');
const env = Object.fromEntries(fs.readFileSync('../.env','utf8').split(/\r?\n/).filter(l=>/^[A-Z_]+=/.test(l)).map(l=>{const i=l.indexOf('=');return [l.slice(0,i), l.slice(i+1).replace(/^"|"$/g,'')]}));
(async () => {
  const c = new Client({ connectionString: (env.DIRECT_URL || env.DATABASE_URL).replace(/[?&]sslmode=[^&]*/,''), ssl: { ca: fs.readFileSync('certs/supabase-prod-ca-2021.crt','utf8'), rejectUnauthorized: true } });
  await c.connect();
  const q = async (s) => (await c.query(s)).rows;
  console.log((await q('select version()'))[0].version);
  console.log('server_version:', (await q('show server_version'))[0].server_version);
  console.log('available postgis:', JSON.stringify(await q("select name, default_version, installed_version from pg_available_extensions where name in ('postgis','pg_cron','pgcrypto') order by name")));
  console.log('max_connections:', (await q('show max_connections'))[0].max_connections);
  const host = new URL(env.DIRECT_URL || env.DATABASE_URL).host.replace(/^[^@]*@/,''); console.log('host:', host.replace(/[a-z0-9]{20}/,'<ref>'));
  await c.end();
})().catch(e => { console.error('ERROR', e.code || '', e.message); process.exit(1); });
