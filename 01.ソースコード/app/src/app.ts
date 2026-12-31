import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { routePath } from 'hono/route';
import type { Config } from './config.js';
import { errorType, location, writeLog } from './log.js';
import type { Store } from './store.js';
import { isUuid, parseDone, parseTitle } from './validate.js';

type Env = { Variables: { requestId: string; unmatched?: boolean } };

class DebugError extends Error {
  override name = 'DebugError';
}

export function createApp(store: Store, config: Pick<Config, 'debugError'>) {
  const app = new Hono<Env>();
  const fail = (c: Context<Env>, status: 400 | 404 | 500, error: string) =>
    c.json({ error, requestId: c.get('requestId') }, status);
  const invalid = (c: Context<Env>) => fail(c, 400, 'invalid_request');
  const notFound = (c: Context<Env>) => fail(c, 404, 'not_found');

  app.use(async (c, next) => {
    c.set('requestId', randomUUID());
    await next();
    const status = c.res.status;
    writeLog({
      level: status >= 500 ? 'error' : 'info',
      requestId: c.get('requestId'),
      method: c.req.method,
      route: c.get('unmatched') ? 'unmatched' : routePath(c, -1), // 実際のパスは利用者の入力を含む
      status,
      ...(status >= 500 && { errorType: errorType(c.error), location: location(c.error) }),
    });
  });

  app.get('/healthz', (c) => c.json({ status: 'ok' }));

  app.get('/todos', async (c) => c.json({ items: await store.list() }));

  app.post('/todos', async (c) => {
    const title = parseTitle(await c.req.text());
    return title === null ? invalid(c) : c.json(await store.create(title), 201);
  });

  app.patch('/todos/:id', async (c) => {
    const id = c.req.param('id');
    if (!isUuid(id)) return notFound(c);
    const done = parseDone(await c.req.text());
    if (done === null) return invalid(c);
    const todo = await store.setDone(id, done);
    return todo ? c.json(todo) : notFound(c);
  });

  app.delete('/todos/:id', async (c) => {
    const id = c.req.param('id');
    return isUuid(id) && (await store.remove(id)) ? c.body(null, 204) : notFound(c);
  });

  if (config.debugError) {
    app.post('/debug/error', () => {
      throw new DebugError('debug');
    });
  }

  app.notFound((c) => {
    c.set('unmatched', true);
    return notFound(c);
  });
  app.onError((_e, c) => fail(c, 500, 'internal'));

  return app;
}
