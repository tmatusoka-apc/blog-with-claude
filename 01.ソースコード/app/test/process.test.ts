import { describe, expect, it } from 'vitest';
import { closedEndpoint, DYNAMODB_ENDPOINT, parseLines, run, runApp, send, setup } from './helper.ts';

const MARKER = 'SECRET-MARKER';
const baseKeys = ['time', 'level', 'requestId', 'method', 'route', 'status'];

describe('T-09 ログに利用者の入力を出さない', () => {
  it('標準出力と標準エラーに目印が0件', async () => {
    const { tableName } = await setup();
    const normal = await runApp({ TABLE_NAME: tableName, AWS_ENDPOINT_URL_DYNAMODB: DYNAMODB_ENDPOINT });
    const broken = await runApp({ AWS_ENDPOINT_URL_DYNAMODB: await closedEndpoint() });
    const title = { title: MARKER };
    const statuses = [
      await fetch(`${normal.url}/todos`, send('POST', title)),
      await fetch(`${normal.url}/todos`, send('POST', `{"title":"${MARKER}`)),
      await fetch(`${normal.url}/todos`, send('POST', { title: [MARKER] })),
      await fetch(`${normal.url}/todos/${MARKER}`, { method: 'DELETE' }),
      await fetch(`${normal.url}/${MARKER}?q=${MARKER}`),
      await fetch(`${broken.url}/todos`, send('POST', title)),
    ].map((r) => r.status);
    for (const app of [normal, broken]) app.child.kill();
    await Promise.all([normal.exited, broken.exited]);

    expect(statuses).toEqual([201, 400, 400, 404, 404, 500]);
    const logs = parseLines(normal.output.stdout).filter((l) => l.route !== '/healthz');
    expect(logs.map((l) => l.route)).toEqual(['/todos', '/todos', '/todos', '/todos/:id', 'unmatched']);
    for (const { output } of [normal, broken]) {
      expect(output.stdout + output.stderr).not.toContain(MARKER);
      expect(output.stderr).toBe('');
    }
  });
});

describe('T-10 エラーログの形式', () => {
  it('検証用エラーと接続エラーが、1行のJSONで必須項目を持つ', async () => {
    const app = await runApp({ ENABLE_DEBUG_ERROR: 'true', AWS_ENDPOINT_URL_DYNAMODB: await closedEndpoint() });
    const ids = [];
    for (const [path, method] of [['/debug/error', 'POST'], ['/todos', 'GET']] as const) {
      ids.push((await (await fetch(app.url + path, { method })).json()).requestId);
    }
    app.child.kill();
    await app.exited;

    const lines = parseLines(app.output.stdout);
    const errors = lines.filter((l) => l.level === 'error');
    expect(errors).toMatchObject([
      { requestId: ids[0], method: 'POST', route: '/debug/error', status: 500, errorType: 'DebugError', location: expect.stringMatching(/^src\/app\.ts:\d+$/) },
      { requestId: ids[1], method: 'GET', route: '/todos', status: 500, errorType: 'ECONNREFUSED', location: expect.stringMatching(/^src\/store\.ts:\d+$/) },
    ]);
    for (const line of errors) expect(Object.keys(line)).toEqual([...baseKeys, 'errorType', 'location']);
    for (const line of lines.filter((l) => l.level === 'info')) expect(Object.keys(line)).toEqual(baseKeys);
  });
});

describe('T-17 起動失敗と未捕捉の例外', () => {
  it.each([
    ['起動失敗', 'dist/main.js', 'ConfigError', /^src\/config\.ts:\d+$/],
    ['未捕捉の例外', 'test/fixtures/fatal.mjs', 'RangeError', /^unknown$/],
  ])('%s は1行のJSONを出して終了コード1', async (_name, file, errorType, location) => {
    const { output, exited } = run(file, {});
    expect(await exited).toBe(1);
    expect(output.stderr).toBe('');
    expect(output.stdout).not.toContain(MARKER);
    expect(parseLines(output.stdout)).toEqual([
      { time: expect.any(String), level: 'error', requestId: null, method: null, route: null, status: null, errorType, location: expect.stringMatching(location) },
    ]);
  });
});
