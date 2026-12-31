import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';

describe('設定', () => {
  it('既定値', () => {
    expect(loadConfig({ TABLE_NAME: 't' })).toEqual({ tableName: 't', port: 8080, debugError: false });
    expect(loadConfig({ TABLE_NAME: 't', PORT: '' }).port).toBe(8080);
  });

  it.each(['0', '65536', 'abc', '80.5', '-1', '1e3'])('PORT=%s は起動しない', (PORT) => {
    expect(() => loadConfig({ TABLE_NAME: 't', PORT })).toThrow('PORT');
  });

  it.each([undefined, ''])('TABLE_NAME=%s は起動しない', (TABLE_NAME) => {
    expect(() => loadConfig({ TABLE_NAME })).toThrow('TABLE_NAME');
  });

  it.each([['true', true], ['false', false], ['TRUE', false], ['1', false], [undefined, false]])(
    'T-08 ENABLE_DEBUG_ERROR=%s は %s',
    (value, expected) => {
      expect(loadConfig({ TABLE_NAME: 't', ENABLE_DEBUG_ERROR: value }).debugError).toBe(expected);
    },
  );
});

describe('T-13 環境による分岐', () => {
  it('srcに環境名の判定がない', () => {
    for (const file of readdirSync('src')) {
      expect(readFileSync(`src/${file}`, 'utf8'), file).not.toMatch(/NODE_ENV|AWS_LAMBDA_|AWS_EXECUTION_ENV|LAMBDA_TASK_ROOT|localhost|127\.0\.0\.1/);
    }
  });
});
