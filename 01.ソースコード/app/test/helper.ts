import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createTable } from '../scripts/create-table.ts';
import { createApp } from '../src/app.ts';
import { createClient, createStore } from '../src/store.ts';

export const DYNAMODB_ENDPOINT = 'http://127.0.0.1:8000';
export const awsEnv = { AWS_REGION: 'ap-northeast-1', AWS_ACCESS_KEY_ID: 'dummy', AWS_SECRET_ACCESS_KEY: 'dummy' };
Object.assign(process.env, awsEnv);

/** テストごとに別のテーブルを使い、並列でも干渉させない */
export async function setup({ debugError = false } = {}) {
  const client = createClient({ endpoint: DYNAMODB_ENDPOINT });
  const tableName = `test-${randomUUID()}`;
  await createTable(client, tableName);
  return { client, tableName, app: createApp(createStore(client, tableName), { debugError }) };
}

export function appWithEndpoint(endpoint: string, debugError = false) {
  return createApp(createStore(createClient({ endpoint }), 'todos'), { debugError });
}

export const send = (method: string, body?: unknown): RequestInit => ({
  method,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

export async function startServer(listener: RequestListener) {
  const server = createServer(listener).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { port, endpoint: `http://127.0.0.1:${port}`, close };
}

/** 閉じているポートのURL */
export async function closedEndpoint() {
  const { endpoint, close } = await startServer(() => {});
  close();
  return endpoint;
}

/** ビルド済みのコードを別プロセスで動かし、標準出力と標準エラーを集める */
export function run(file: string, env: Record<string, string>) {
  const child = spawn(process.execPath, ['--enable-source-maps', file], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...awsEnv, ...env },
  });
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', (d) => (output.stdout += d));
  child.stderr.on('data', (d) => (output.stderr += d));
  const exited = once(child, 'close').then(([code]) => code as number | null);
  return { child, output, exited };
}

export async function runApp(env: Record<string, string>) {
  const { port, close } = await startServer(() => {});
  close();
  const app = run('dist/main.js', { TABLE_NAME: 'todos', PORT: String(port), ...env });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    const ok = await fetch(`${url}/healthz`).then((r) => r.ok, () => false);
    if (ok) return { ...app, url };
    if (i > 100) throw new Error(`app did not start: ${JSON.stringify(app.output)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export const parseLines = (text: string) => text.trim().split('\n').map((line) => JSON.parse(line));
