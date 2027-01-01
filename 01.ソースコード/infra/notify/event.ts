import { gunzipSync } from 'node:zlib';

export interface Notice {
  kind: 'app-error' | 'alarm';
  time: string;
  errorType: string | null;
  location: string | null;
  api: string | null;
  status: number | 'invalid' | null;
  requestId: string | null;
  alarm: string | null;
  startup: boolean;
}

export interface Target {
  branch: string;
  report: string;
}

const ROUTES = new Set([
  'GET /healthz',
  'GET /todos',
  'POST /todos',
  'PATCH /todos/:id',
  'DELETE /todos/:id',
  'POST /debug/error',
]);
const ALARMS = new Map([
  ['todo-app-app-failure', 'AppFailure'],
  ['todo-app-app-throttle', 'AppThrottle'],
]);

const match = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : 'invalid');
const orNull = <T>(v: unknown, f: (v: unknown) => T) => (v === null ? null : f(v));
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function toTime(v: unknown): string {
  // アラームの時刻は +0000 の形で届く
  const t = typeof v === 'string' ? Date.parse(v.replace(/\+0000$/, 'Z')) : NaN;
  return Number.isNaN(t) ? 'invalid' : new Date(t).toISOString();
}

function toApi(method: unknown, route: unknown): string | null {
  if (method === null && route === null) return null;
  const api = `${method} ${route}`;
  return typeof method === 'string' && typeof route === 'string' && ROUTES.has(api) ? api : 'invalid';
}

function parseJson(message: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(message);
    return isObject(v) ? v : {};
  } catch {
    return {}; // 全項目が invalid になる
  }
}

// 受け取った内容をそのまま渡さず、検査した項目だけで組み立てる
function fromLog(message: string): Notice {
  const raw = parseJson(message);
  return {
    kind: 'app-error',
    time: toTime(raw.time),
    errorType: match(raw.errorType, /^\w{1,64}$/),
    location: match(raw.location, /^(src\/[\w-]{1,40}\.ts:\d{1,5}|unknown)$/),
    api: toApi(raw.method, raw.route),
    status: orNull(raw.status, (v) =>
      typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 599 ? v : 'invalid',
    ),
    requestId: orNull(raw.requestId, (v) => match(v, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)),
    alarm: null,
    startup: raw.requestId === null && raw.method === null && raw.route === null,
  };
}

export function parseEvent(event: unknown): Notice[] {
  if (!isObject(event)) throw new Error('unknown event');

  if (isObject(event.awslogs) && typeof event.awslogs.data === 'string') {
    const data = JSON.parse(gunzipSync(Buffer.from(event.awslogs.data, 'base64')).toString()) as {
      messageType: string;
      logEvents: { message: string }[];
    };
    return data.messageType === 'DATA_MESSAGE' ? data.logEvents.map((e) => fromLog(e.message)) : [];
  }

  if (event.source === 'aws.cloudwatch' && isObject(event.alarmData)) {
    const { alarmName, state } = event.alarmData;
    const alarm = ALARMS.get(String(alarmName));
    if (!alarm) throw new Error('unknown alarm');
    if (!isObject(state) || state.value !== 'ALARM') return [];
    return [
      {
        kind: 'alarm',
        time: toTime(event.time),
        errorType: null,
        location: null,
        api: null,
        status: null,
        requestId: null,
        alarm,
        startup: alarm === 'AppFailure', // 起動失敗の可能性がある
      },
    ];
  }

  throw new Error('unknown event');
}

// 日本時間の YYYYMMDDHHmmssSSS
const jstDigits = (now: number) => new Date(now + 9 * 3_600_000).toISOString().replace(/\D/g, '');

export const jstDate = (now: number) => jstDigits(now).slice(0, 8);

// 保存先はClaudeに決めさせない
export function buildTarget(now: number, seq: number): Target {
  const date = jstDate(now);
  return { branch: `issue-${date}`, report: `incidents/${date}-${jstDigits(now).slice(8)}-${seq}.md` };
}
