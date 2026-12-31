import { randomUUID } from 'node:crypto';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it } from 'vitest';
import { appWithEndpoint, closedEndpoint, send, setup } from './helper.ts';

type App = Awaited<ReturnType<typeof setup>>['app'];
const items = async (app: App) => (await (await app.request('/todos')).json()).items;
const create = async (app: App, title: string) => (await app.request('/todos', send('POST', { title }))).json();

describe('T-01 登録', () => {
  it('201を返し、一覧が1件増える', async () => {
    const { app } = await setup();
    const res = await app.request('/todos', send('POST', { title: '  牛乳を買う ' }));
    expect(res.status).toBe(201);
    const todo = await res.json();
    expect(todo).toMatchObject({ title: '牛乳を買う', done: false });
    expect(await items(app)).toEqual([todo]);
  });
});

describe('T-02 入力チェック', () => {
  it.each([
    ['空', { title: '' }],
    ['空白のみ', { title: ' 　\t' }],
    ['101文字', { title: 'あ'.repeat(101) }],
    ['項目なし', {}],
    ['型違い', { title: 1 }],
    ['null', null],
    ['不正なJSON', '{"title":'],
  ])('%s は400で、登録されない', async (_name, body) => {
    const { app } = await setup();
    const res = await app.request('/todos', send('POST', body));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_request');
    expect(await items(app)).toEqual([]);
  });

  it.each([['1文字', 'a'], ['100文字', 'あ'.repeat(100)], ['絵文字100個', '😀'.repeat(100)]])('%s は201', async (_name, title) => {
    const { app } = await setup();
    expect((await app.request('/todos', send('POST', { title }))).status).toBe(201);
  });
});

describe('T-03 一覧', () => {
  it('0件なら空の一覧', async () => {
    const { app } = await setup();
    const res = await app.request('/todos');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
  });

  it('1MBを超えても全件を作成順で返し、余分な属性を出さない', { timeout: 30_000 }, async () => {
    const { app, client, tableName } = await setup();
    const todos = [3, 1, 5, 2, 4].map((n) => ({ id: randomUUID(), title: `t${n}`, done: false, createdAt: `2026-01-0${n}T00:00:00.000Z` }));
    const db = DynamoDBDocumentClient.from(client);
    for (const todo of todos) await db.send(new PutCommand({ TableName: tableName, Item: { ...todo, extra: 'x'.repeat(300_000) } }));
    expect(await items(app)).toEqual(todos.toSorted((a, b) => (a.createdAt < b.createdAt ? -1 : 1)));
  });
});

describe('T-04 完了切替', () => {
  it('完了と未完了を相互に変更でき、一覧でも一致', async () => {
    const { app } = await setup();
    const todo = await create(app, 'a');
    for (const done of [true, false]) {
      const res = await app.request(`/todos/${todo.id}`, send('PATCH', { done }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ...todo, done });
      expect(await items(app)).toEqual([{ ...todo, done }]);
    }
  });

  it.each([[{ done: 'true' }], [{}], ['{']])('真偽値以外 %j は400', async (body) => {
    const { app } = await setup();
    const todo = await create(app, 'a');
    expect((await app.request(`/todos/${todo.id}`, send('PATCH', body))).status).toBe(400);
  });
});

describe('T-05 削除', () => {
  it('204を返し、一覧に出ない', async () => {
    const { app } = await setup();
    const [a, b] = [await create(app, 'a'), await create(app, 'b')];
    expect((await app.request(`/todos/${a.id}`, { method: 'DELETE' })).status).toBe(204);
    expect(await items(app)).toEqual([b]);
  });
});

describe('T-06 存在しないToDo', () => {
  it.each([
    ['PATCH', randomUUID()],
    ['PATCH', 'not-uuid'],
    ['DELETE', randomUUID()],
    ['DELETE', 'not-uuid'],
  ])('%s %s は404で、新しく作られない', async (method, id) => {
    const { app } = await setup();
    const res = await app.request(`/todos/${id}`, method === 'PATCH' ? send('PATCH', { done: true }) : { method });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('not_found');
    expect(await items(app)).toEqual([]);
  });
});

describe('T-07 稼働確認', () => {
  it('DynamoDBに接続できなくても200', async () => {
    const res = await appWithEndpoint(await closedEndpoint()).request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});

describe('T-08 検証用エラー', () => {
  it('有効なら500、無効なら404', async () => {
    const endpoint = await closedEndpoint();
    expect((await appWithEndpoint(endpoint, true).request('/debug/error', { method: 'POST' })).status).toBe(500);
    expect((await appWithEndpoint(endpoint, false).request('/debug/error', { method: 'POST' })).status).toBe(404);
  });
});

describe('T-11 エラー応答', () => {
  it('500の応答は error と requestId だけ', async () => {
    const app = appWithEndpoint(await closedEndpoint(), true);
    for (const res of [await app.request('/debug/error', { method: 'POST' }), await app.request('/todos')]) {
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal', requestId: expect.any(String) });
    }
  });
});
