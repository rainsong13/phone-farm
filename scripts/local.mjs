import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, openSync, closeSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { Client } from 'pg';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
process.loadEnvFile('.env');
const node = path.join(root, '.runtime/node/bin/node');
const pg = path.join(root, '.runtime/Postgres.app/Contents/Versions/17/bin');
process.env.PATH = `${path.dirname(node)}:${pg}:/usr/bin:/bin:/usr/sbin:/sbin`;
process.env.APPIUM_HOME = path.join(root, '.appium2');
process.env.NO_PROXY = '127.0.0.1,localhost,::1';
const local = path.join(root, '.local');
const data = path.join(root, '.postgres-data');
const logs = path.join(local, 'logs');
const runDir = path.join(local, 'run');
for (const dir of [local, logs, runDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
const connection = new URL(process.env.DATABASE_URL);
const port = connection.port || '5432';
const web = `http://${process.env.WEB_HOST || '127.0.0.1'}:${process.env.WEB_PORT || 3000}`;
const appium = `http://127.0.0.1:${process.env.APPIUM_PORT || 4725}`;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function command(exe, args) {
  const r = spawnSync(exe, args, { cwd: root, env: process.env, stdio: 'inherit' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${path.basename(exe)} failed (${r.status}). See ${logs}`);
}
function alive(name) {
  try {
    const pid = Number(readFileSync(path.join(runDir, `${name}.pid`), 'utf8'));
    if (!Number.isInteger(pid) || pid < 2) return false;
    process.kill(pid, 0);
    return pid;
  } catch { return false; }
}
function start(name, args) {
  if (alive(name)) return;
  const fd = openSync(path.join(logs, `${name}.log`), 'a', 0o600);
  const child = spawn(node, args, { cwd: root, env: process.env, detached: true, stdio: ['ignore', fd, fd] });
  closeSync(fd);
  child.on('error', e => console.error(`${name}: ${e.message}`));
  if (!child.pid) throw new Error(`Could not start ${name}`);
  writeFileSync(path.join(runDir, `${name}.pid`), String(child.pid), { mode: 0o600 });
  child.unref();
}
async function health(url, socketPath) {
  return new Promise(resolve => {
    const req = socketPath ? http.get({ socketPath, path: '/health' }, respond) : http.get(url, respond);
    function respond(res) { res.resume(); resolve(res.statusCode === 200); }
    req.setTimeout(1500, () => req.destroy());
    req.on('error', () => resolve(false));
  });
}
async function wait(name, check) {
  for (let i = 0; i < 60; i++) {
    if (await check()) return;
    if (name !== 'postgres' && !alive(name)) throw new Error(`${name} exited. Read ${path.join(logs, name + '.log')}`);
    await delay(500);
  }
  throw new Error(`${name} did not become ready. Read ${logs}`);
}
async function database() {
  if (!existsSync(path.join(data, 'PG_VERSION'))) {
    command(path.join(pg, 'initdb'), ['-D', data, '--username=' + os.userInfo().username, '--auth-local=peer', '--auth-host=scram-sha-256', '--encoding=UTF8', '--no-instructions']);
    writeFileSync(path.join(data, 'postgresql.auto.conf'), `listen_addresses = '127.0.0.1'\nport = ${Number(port)}\nunix_socket_directories = '${local.replaceAll("'", "''")}'\n`, { mode: 0o600 });
  }
  const status = spawnSync(path.join(pg, 'pg_ctl'), ['-D', data, 'status'], { stdio: 'ignore' });
  if (status.status !== 0) command(path.join(pg, 'pg_ctl'), ['-D', data, '-l', path.join(logs, 'postgres.log'), '-w', 'start']);
  const admin = new Client({ host: local, port: Number(port), user: os.userInfo().username, database: 'postgres' });
  await admin.connect();
  const user = decodeURIComponent(connection.username);
  const password = decodeURIComponent(connection.password);
  const db = decodeURIComponent(connection.pathname.slice(1));
  const ident = value => '"' + value.replaceAll('"', '""') + '"';
  const literal = value => "'" + value.replaceAll("'", "''") + "'";
  try {
    const roles = await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [user]);
    if (!roles.rowCount) await admin.query(`CREATE ROLE ${ident(user)} LOGIN PASSWORD ${literal(password)}`);
    const databases = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [db]);
    if (!databases.rowCount) await admin.query(`CREATE DATABASE ${ident(db)} OWNER ${ident(user)}`);
  } finally { await admin.end(); }
  command(node, ['--env-file=.env', '--import', 'tsx', 'src/database/migrate.ts']);
}
const ts = file => ['--env-file-if-exists=.env', '--env-file-if-exists=.env.devices', '--import', 'tsx', file];
const socket = path.resolve(process.env.WDA_SERVICE_SOCKET || '.wda/wda-service.sock');
async function main() {
  const action = process.argv[2] || 'start';
  if (action === 'start') {
    await database();
    command(node, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.web.json']);
    start('appium', ['node_modules/appium/index.js', '--address', '127.0.0.1', '--base-path', '/', '--port', process.env.APPIUM_PORT || '4725', '--log-level', 'info']);
    await wait('appium', () => health(appium + '/status'));
    start('wda', ts('src/devices/wda-service.ts'));
    await wait('wda', () => health(null, socket));
    start('worker', ts('src/scheduler/worker.ts'));
    start('web', ts('src/api/server.ts'));
    await wait('web', () => health(web + '/health'));
    await delay(1000);
    if (!alive('worker')) throw new Error(`Worker exited; read ${logs}/worker.log`);
    console.log(`Phone Farm is ready: ${web}\nLogs: ${logs}\nConnect and register an iPhone to enable device control.`);
  } else if (action === 'status') {
    for (const name of ['appium', 'wda', 'worker', 'web']) console.log(`${name}: ${alive(name) ? 'running' : 'stopped'}`);
    console.log(`Dashboard health: ${await health(web + '/health') ? 'OK' : 'unavailable'}`);
    const r = spawnSync(path.join(pg, 'pg_ctl'), ['-D', data, 'status'], { stdio: 'inherit' });
    if (r.status !== 0) process.exitCode = 1;
  } else if (action === 'stop') {
    for (const name of ['web', 'worker', 'wda', 'appium']) {
      const pid = alive(name);
      if (!pid) continue;
      process.kill(pid, 'SIGTERM');
      for (let i = 0; i < 40 && alive(name); i++) await delay(250);
      if (alive(name)) throw new Error(`${name} is still stopping; retry shortly.`);
      try { unlinkSync(path.join(runDir, `${name}.pid`)); } catch {}
    }
    if (existsSync(path.join(data, 'postmaster.pid'))) command(path.join(pg, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']);
    console.log('Phone Farm stopped.');
  } else throw new Error('Usage: ./phone-farm-local start|status|stop');
}
try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
