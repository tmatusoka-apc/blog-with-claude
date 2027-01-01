import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { SSMClient } from '@aws-sdk/client-ssm';
import { fire, loadRoutine, type Routine, StageError } from './claude.ts';
import { buildTarget, type Notice, parseEvent } from './event.ts';
import { decide } from './limit.ts';

interface Context {
  getRemainingTimeInMillis(): number;
}

const MIN_REMAINING = 10_000;

const writeLog = (result: 'sent' | 'skipped' | 'failed', notice: Notice | null, extra = {}) =>
  console.log(
    JSON.stringify({
      time: new Date().toISOString(),
      result,
      errorType: notice?.errorType ?? notice?.alarm ?? null,
      location: notice?.location ?? null,
      ...extra,
    }),
  );

export function createHandler(
  db: DynamoDBClient,
  ssm: SSMClient,
  env: NodeJS.ProcessEnv,
  f: typeof fetch = fetch,
  clock: () => number = Date.now,
) {
  return async (event: unknown, context: Context): Promise<void> => {
    const now = clock(); // 判定と保存先の日付をそろえるため、1度だけ取る
    let failed = false;
    let notices: Notice[] = [];
    let routine: Routine | undefined;

    try {
      notices = parseEvent(event);
    } catch {
      failed = true;
      writeLog('failed', null, { stage: 'parse' });
    }

    for (const [i, notice] of notices.entries()) {
      if (context.getRemainingTimeInMillis() < MIN_REMAINING) {
        failed = true;
        writeLog('failed', notice, { stage: 'timeout' });
        continue;
      }
      try {
        const decision = await decide(db, env.NOTICE_TABLE!, notice, now);
        if (decision !== 'send') {
          writeLog('skipped', notice, { reason: decision });
          continue;
        }
        routine ??= await loadRoutine(ssm, env.ROUTINE_PARAM!);
        await fire(routine, notice, buildTarget(now, i + 1), f);
        writeLog('sent', notice);
      } catch (e) {
        failed = true;
        writeLog('failed', notice, e instanceof StageError ? { stage: e.stage, status: e.status } : { stage: 'limit' });
      }
    }

    // Errorsに数えさせ、アラームからメールを送る。元の例外は含めない
    if (failed) throw new Error('notification failed');
  };
}

const config = {
  maxAttempts: 2,
  requestHandler: { connectionTimeout: 1000, requestTimeout: 2000, throwOnRequestTimeout: true },
};

export const handler = createHandler(new DynamoDBClient(config), new SSMClient(config), process.env);
