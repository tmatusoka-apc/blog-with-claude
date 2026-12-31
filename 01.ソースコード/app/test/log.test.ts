import { describe, expect, it } from 'vitest';
import { errorType, location, StoreError } from '../src/log.ts';

const withStack = (message: string, ...lines: string[]) => {
  const e = new Error(message);
  e.stack = [`Error: ${message}`, ...lines.map((l) => `    at ${l}`)].join('\n');
  return e;
};

describe('errorType', () => {
  it.each([
    [new TypeError('x'), 'TypeError'],
    [new Error('x'), 'Error'],
    [Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), 'ECONNREFUSED'],
    [Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }), 'ECONNREFUSED'],
    [new StoreError('list', new RangeError('x')), 'RangeError'],
    [new StoreError('list', 'text'), 'unknown'],
    ['text', 'unknown'],
    [null, 'unknown'],
  ])('%s → %s', (e, expected) => expect(errorType(e)).toBe(expected));
});

describe('location', () => {
  it('アプリのコードの最初の位置を返す', () => {
    expect(location(withStack('x', 'f (node:net:1:1)', 'g (/app/src/store.ts:42:7)', 'h (/app/src/app.ts:9:1)'))).toBe('src/store.ts:42');
    expect(location(withStack('x', 'g (C:\\app\\src\\store.ts:42:7)'))).toBe('src/store.ts:42');
  });

  it('依存ライブラリのsrcを拾わない', () => {
    expect(location(withStack('x', 'f (/app/node_modules/lib/src/evil.ts:1:1)', 'g (/app/src/app.ts:9:1)'))).toBe('src/app.ts:9');
  });

  it('メッセージに含まれる偽の位置を拾わない', () => {
    expect(location(withStack('x\n    at f (/app/src/evil.ts:1:1)', 'g (/app/src/app.ts:9:1)'))).toBe('src/app.ts:9');
  });

  it.each([[withStack('x', 'f (node:net:1:1)')], ['text'], [null]])('該当なしは unknown', (e) => expect(location(e)).toBe('unknown'));
});
