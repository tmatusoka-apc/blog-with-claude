export class StoreError extends Error {
  override name = 'StoreError';
  constructor(operation: string, cause: unknown) {
    super(operation, { cause });
  }
}

export interface LogEntry {
  level: 'info' | 'error';
  requestId: string | null;
  method: string | null;
  route: string | null;
  status: number | null;
  errorType?: string;
  location?: string;
}

export function writeLog(entry: LogEntry, done?: () => void): void {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`, done);
}

/** 例外の種類。メッセージは利用者の入力を含む可能性があるため、記録しない */
export function errorType(e: unknown): string {
  const source = e instanceof StoreError ? e.cause : e;
  if (!(source instanceof Error)) return 'unknown';
  const code = (source as { code?: unknown }).code;
  const isGeneric = source.name === 'Error' || source.name === 'AggregateError';
  return isGeneric && typeof code === 'string' ? code : source.name;
}

/** アプリのコードで最初に現れる位置。メッセージ部分は偽の位置を含み得るため、先に取り除く */
export function location(e: unknown): string {
  if (!(e instanceof Error) || !e.stack) return 'unknown';
  const start = e.stack.indexOf(e.message);
  if (start < 0) return 'unknown';
  for (const line of e.stack.slice(start + e.message.length).split('\n')) {
    if (line.includes('node_modules')) continue;
    const match = /[\\/]src[\\/]([\w-]+\.ts:\d+)/.exec(line);
    if (match) return `src/${match[1]}`;
  }
  return 'unknown';
}

export function exitWithError(e: unknown): void {
  writeLog(
    { level: 'error', requestId: null, method: null, route: null, status: null, errorType: errorType(e), location: location(e) },
    () => process.exit(1), // 出力の完了後に終了し、ログの欠落を防ぐ
  );
}

export function installFatalHandler(): void {
  process.on('uncaughtException', exitWithError);
}
