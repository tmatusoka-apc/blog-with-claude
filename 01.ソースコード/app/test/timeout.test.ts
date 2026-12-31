import type { RequestListener } from 'node:http';
import { describe, it } from 'vitest';
import { appWithEndpoint, startServer } from './helper.ts';

describe.concurrent('T-12 待ち時間', () => {
  const cases: [string, RequestListener][] = [
    ['応答しないサーバー', () => {}],
    ['ヘッダーだけ返して止まるサーバー', (_req, res) => { res.writeHead(200, { 'content-type': 'application/x-amz-json-1.0' }); res.flushHeaders(); }],
    ['本文の途中で止まるサーバー', (_req, res) => { res.writeHead(200, { 'content-type': 'application/x-amz-json-1.0' }); res.write('{"Items":['); }],
  ];
  it.for(cases)('%s でも10秒未満で500', { timeout: 30_000 }, async ([, listener], { expect }) => {
    const server = await startServer(listener);
    const start = Date.now();
    const res = await appWithEndpoint(server.endpoint).request('/todos');
    const elapsed = Date.now() - start;
    server.close();
    expect(res.status).toBe(500);
    expect(elapsed).toBeLessThan(10_000);
  });
});
