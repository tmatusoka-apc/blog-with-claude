import { GetItemCommand } from '@aws-sdk/client-dynamodb';
import type { SSMClient } from '@aws-sdk/client-ssm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandler } from '../notify/handler.ts';
import { alarmEvent, appLog, createNoticeTable, db, deleteTable, logEvent, T0 } from './helper.ts';

const URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_test/fire';
const SECRET = 'SECRET-TOKEN';
const VALID = JSON.stringify({ url: URL, token: SECRET });

let table: string;
let lines: string[];
beforeEach(async () => {
  table = await createNoticeTable();
  lines = [];
  vi.spyOn(console, 'log').mockImplementation((line: string) => void lines.push(line));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await deleteTable(table);
});

function setup(options: { value?: string; statuses?: (number | 'network')[]; now?: number } = {}) {
  const requests: { url: string; init: RequestInit }[] = [];
  const statuses = [...(options.statuses ?? [])];
  const fetchStub = (async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    const status = statuses.shift() ?? 200;
    if (status === 'network') throw new Error(`connect failed ${SECRET}`);
    return new Response(`session ${SECRET}`, { status });
  }) as unknown as typeof fetch;
  const ssmSend = vi.fn(async () => ({ Parameter: { Value: options.value ?? VALID } }));
  const env = { NOTICE_TABLE: table, ROUTINE_PARAM: '/todo-app/claude-routine' };
  const ssm = { send: ssmSend } as unknown as SSMClient;
  const handler = createHandler(db, ssm, env, fetchStub, () => options.now ?? T0);
  const run = (event: unknown, remaining: () => number = () => 30_000) =>
    handler(event, { getRemainingTimeInMillis: remaining });
  const payloads = () => requests.map((r) => JSON.parse(JSON.parse(r.init.body as string).text));
  return { run, requests, payloads, ssmSend };
}

const errors = (...types: string[]) => logEvent(types.map((errorType) => appLog({ errorType })));
const logs = () => lines.map((l) => JSON.parse(l));

describe('送信', () => {
  it('検査した項目と保存先だけを送る', async () => {
    const { run, requests, payloads } = setup();
    await run(logEvent([appLog({ title: 'LEAK' })]));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: URL,
      init: {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: `Bearer ${SECRET}`, 'anthropic-version': '2026-10-21' },
      },
    });
    expect(payloads()).toEqual([
      {
        kind: 'app-error',
        time: '2027-01-01T00:00:00.000Z',
        errorType: 'DebugError',
        location: 'src/app.ts:61',
        api: 'POST /debug/error',
        status: 500,
        requestId: '00000000-0000-4000-8000-000000000001',
        alarm: null,
        startup: false,
        branch: 'issue-20270101',
        report: 'incidents/20270101-100000000-1.md',
      },
    ]);
    expect(logs()).toMatchObject([{ result: 'sent', errorType: 'DebugError', location: 'src/app.ts:61' }]);
  });

  it('アラームは異常の名前をログに残す', async () => {
    const { run, payloads } = setup();
    await run(alarmEvent('todo-app-app-throttle'));
    expect(payloads()).toMatchObject([{ kind: 'alarm', alarm: 'AppThrottle', errorType: null }]);
    expect(logs()).toMatchObject([{ result: 'sent', errorType: 'AppThrottle', location: null }]);
  });

  it('制限で送らない場合は、トークンを取得せず理由を残す', async () => {
    await setup().run(errors('A'));
    const { run, requests, ssmSend } = setup();
    await run(errors('A'));
    expect(requests).toHaveLength(0);
    expect(ssmSend).not.toHaveBeenCalled();
    expect(logs()[1]).toMatchObject({ result: 'skipped', reason: 'within-60min' });
  });

  it('トークンの取得は1回の実行につき1回', async () => {
    const { run, ssmSend } = setup();
    await run(errors('A', 'B', 'C'));
    expect(ssmSend).toHaveBeenCalledTimes(1);
  });
});

describe('IT-07 1件の失敗で止まらない', () => {
  it('残りを送り、最後に例外で終わる', async () => {
    const { run, payloads } = setup({ statuses: [500, 200] });
    await expect(run(errors('A', 'B'))).rejects.toThrow('notification failed');
    expect(payloads().map((p) => [p.errorType, p.report.at(-4)])).toEqual([
      ['A', '1'],
      ['B', '2'],
    ]);
    expect(logs()).toMatchObject([
      { result: 'failed', errorType: 'A', stage: 'fire', status: 500 },
      { result: 'sent', errorType: 'B' },
    ]);
  });
});

describe('IT-08, IT-09 秘密情報を出さない、ほかの宛先に送らない', () => {
  const bad = (url: string) => JSON.stringify({ url, token: SECRET });
  it.each<[string, Parameters<typeof setup>[0], string, number | null, number]>([
    ['401', { statuses: [401] }, 'fire', 401, 1],
    ['200以外の成功', { statuses: [201] }, 'fire', 201, 1],
    ['通信の失敗', { statuses: ['network'] }, 'fire', null, 1],
    ['壊れた値', { value: `{"token":"${SECRET}` }, 'load-routine', null, 0],
    ['空の値', { value: '' }, 'load-routine', null, 0],
    ['null', { value: 'null' }, 'invalid-routine', null, 0],
    ['別のホスト', { value: bad(`https://example.com/${SECRET}`) }, 'invalid-routine', null, 0],
    ['似たホスト', { value: bad('https://api.anthropic.com.example.com/v1/claude_code/routines/t/fire') }, 'invalid-routine', null, 0],
    ['http', { value: bad(URL.replace('https', 'http')) }, 'invalid-routine', null, 0],
    ['利用者情報つき', { value: bad(URL.replace('https://', 'https://api.anthropic.com@example.com/')) }, 'invalid-routine', null, 0],
    ['改行を含むトークン', { value: JSON.stringify({ url: URL, token: `${SECRET}\nx` }) }, 'invalid-routine', null, 0],
  ])('%s', async (_name, options, stage, status, sent) => {
    const { run, requests } = setup(options);
    const error = await run(errors('A')).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('notification failed');
    expect((error as Error).cause).toBeUndefined();
    expect(requests).toHaveLength(sent);
    expect(logs()).toMatchObject([{ result: 'failed', stage, status }]);
    expect(lines.join() + (error as Error).stack).not.toContain(SECRET);
  });

  it('読めない通知の中身を出さない', async () => {
    const { run } = setup();
    await expect(run({ foo: SECRET })).rejects.toThrow('notification failed');
    expect(logs()).toMatchObject([{ result: 'failed', stage: 'parse' }]);
    expect(lines.join()).not.toContain(SECRET);
  });
});

describe('IT-24 日付の一致', () => {
  it.each([
    ['2027-01-01T14:59:59.999Z', '20270101'],
    ['2027-01-01T15:00:00.000Z', '20270102'],
  ])('%s', async (now, date) => {
    const { run, payloads } = setup({ now: Date.parse(now) });
    await run(errors('A'));
    expect(payloads()[0].branch).toBe(`issue-${date}`);
    const { Item } = await db.send(new GetItemCommand({ TableName: table, Key: { pk: { S: `day#${date}` } } }));
    expect(Item?.count).toEqual({ N: '1' });
  });
});

describe('IT-25 残り時間の不足', () => {
  it('10秒を切ったら残りを失敗として記録する', async () => {
    const { run, payloads } = setup();
    const remaining = [10_000, 9_999, 9_000];
    await expect(run(errors('A', 'B', 'C'), () => remaining.shift()!)).rejects.toThrow('notification failed');
    expect(payloads().map((p) => p.errorType)).toEqual(['A']);
    expect(logs()).toMatchObject([
      { result: 'sent', errorType: 'A' },
      { result: 'failed', errorType: 'B', stage: 'timeout' },
      { result: 'failed', errorType: 'C', stage: 'timeout' },
    ]);
  });

  it('記録の失敗は limit になる', async () => {
    const { run, requests } = setup();
    await deleteTable(table);
    await expect(run(errors('A'))).rejects.toThrow('notification failed');
    table = await createNoticeTable();
    expect(requests).toHaveLength(0);
    expect(logs()).toMatchObject([{ result: 'failed', stage: 'limit' }]);
  });
});
