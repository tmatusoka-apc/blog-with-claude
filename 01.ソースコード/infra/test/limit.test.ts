import { type DynamoDBClient, GetItemCommand, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decide } from '../notify/limit.ts';
import { alarmEvent, appLog, createNoticeTable, db, deleteTable, logEvent, MINUTE, notice, startupLog, T0 } from './helper.ts';

let table: string;
beforeEach(async () => {
  table = await createNoticeTable();
});
afterEach(() => deleteTable(table));

const error = (errorType: string) => notice(logEvent([appLog({ errorType })]));
const at = (n: ReturnType<typeof notice>, minutes: number) => decide(db, table, n, T0 + minutes * MINUTE);
const getItem = async (pk: string) =>
  (await db.send(new GetItemCommand({ TableName: table, Key: { pk: { S: pk } } }))).Item;

describe('IT-04 同じエラーは60分に1回', () => {
  it('59分後は送らず、60分後に送る', async () => {
    expect(await at(error('A'), 0)).toBe('send');
    expect(await at(error('A'), 59)).toBe('within-60min');
    expect(await at(error('A'), 60)).toBe('send');
  });

  it('種類か場所が違えば送る', async () => {
    expect(await at(error('A'), 0)).toBe('send');
    expect(await at(error('B'), 0)).toBe('send');
    expect(await at(notice(logEvent([appLog({ errorType: 'A', location: 'src/store.ts:1' })])), 0)).toBe('send');
  });

  it('送らなかった場合は回数に数えない', async () => {
    await at(error('A'), 0);
    await at(error('A'), 1);
    expect((await getItem('day#20270101'))?.count).toEqual({ N: '1' });
  });
});

describe('IT-05 1日5回', () => {
  it('6件目を送らず、日本時間の翌日は送る', async () => {
    for (const type of ['A', 'B', 'C', 'D', 'E']) expect(await at(error(type), 0)).toBe('send');
    expect(await at(error('F'), 0)).toBe('daily-limit');
    expect(await at(error('F'), 13 * 60 + 59)).toBe('daily-limit'); // 23:59
    expect(await at(error('F'), 14 * 60)).toBe('send'); // 翌日 0:00
  });

  it('古い記録に有効期限を付ける', async () => {
    await at(error('A'), 0);
    expect((await getItem('day#20270101'))?.expiresAt).toEqual({ N: String(T0 / 1000 + 2 * 86_400) });
    expect((await getItem('error#A#src/app.ts:61'))?.expiresAt).toEqual({ N: String(T0 / 1000 + 86_400) });
  });
});

describe('IT-06 起動失敗の重複', () => {
  const log = () => notice(logEvent([startupLog()]));
  const alarm = () => notice(alarmEvent('todo-app-app-failure'));

  it('10分以内のもう一方を送らない。順番が逆でも同じ', async () => {
    expect(await at(log(), 0)).toBe('send');
    expect(await at(alarm(), 9)).toBe('same-startup');
    await deleteTable(table);
    table = await createNoticeTable();
    expect(await at(alarm(), 0)).toBe('send');
    expect(await at(log(), 9)).toBe('same-startup');
  });

  it('10分を過ぎたアラームは送る', async () => {
    expect(await at(log(), 0)).toBe('send');
    expect(await at(alarm(), 10)).toBe('send');
  });

  it('60分の制限で送らなかった場合も重複しない', async () => {
    expect(await at(log(), 0)).toBe('send');
    expect(await at(log(), 30)).toBe('within-60min');
    expect(await at(alarm(), 31)).toBe('same-startup');
  });

  it('呼び出しの制限は起動失敗と区別する', async () => {
    expect(await at(log(), 0)).toBe('send');
    expect(await at(notice(alarmEvent('todo-app-app-throttle')), 1)).toBe('send');
  });
});

describe('IT-25 競合は制限と扱わない', () => {
  it('条件の不一致以外の失敗は例外', async () => {
    const conflict = new TransactionCanceledException({
      message: 'conflict',
      $metadata: {},
      CancellationReasons: [{ Code: 'None' }, { Code: 'TransactionConflict' }],
    });
    const busy = { send: () => Promise.reject(conflict) } as unknown as DynamoDBClient;
    await expect(decide(busy, table, error('A'), T0)).rejects.toBe(conflict);
  });
});
