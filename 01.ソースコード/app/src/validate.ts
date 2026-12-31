const MAX_TITLE_LENGTH = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseObject(body: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(body);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function parseTitle(body: string): string | null {
  const title = parseObject(body)?.title;
  if (typeof title !== 'string') return null;
  const trimmed = title.trim();
  const length = [...trimmed].length; // 絵文字を1文字と数えるため、コードポイント単位
  return length >= 1 && length <= MAX_TITLE_LENGTH ? trimmed : null;
}

export function parseDone(body: string): boolean | null {
  const done = parseObject(body)?.done;
  return typeof done === 'boolean' ? done : null;
}

export function isUuid(id: string): boolean {
  return UUID.test(id);
}
