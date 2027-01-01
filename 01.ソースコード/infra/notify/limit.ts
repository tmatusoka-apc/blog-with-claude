import {
  type DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  TransactionCanceledException,
  TransactWriteItemsCommand,
} from '@aws-sdk/client-dynamodb';
import { jstDate, type Notice } from './event.ts';

export type Decision = 'send' | 'same-startup' | 'within-60min' | 'daily-limit';

const MINUTE = 60_000;
const DAY_SECONDS = 86_400;
const DAILY_MAX = 5;

export async function decide(db: DynamoDBClient, table: string, notice: Notice, now: number): Promise<Decision> {
  const expiresIn = (days: number) => ({ N: String(Math.floor(now / 1000) + days * DAY_SECONDS) });

  if (notice.startup) {
    // 起動失敗はログとアラームの両方で届くことがある。先に届いたほうだけを扱う
    const { Item } = await db.send(
      new GetItemCommand({ TableName: table, Key: { pk: { S: 'startup' } }, ConsistentRead: true }),
    );
    const otherKind = Item?.kind?.S !== undefined && Item.kind.S !== notice.kind;
    if (otherKind && now - Number(Item.at?.N) < 10 * MINUTE) return 'same-startup';
    await db.send(
      new PutItemCommand({
        TableName: table,
        Item: { pk: { S: 'startup' }, kind: { S: notice.kind }, at: { N: String(now) }, expiresAt: expiresIn(1) },
      }),
    );
  }

  const key = notice.alarm ? `alarm#${notice.alarm}` : `error#${notice.errorType}#${notice.location}`;
  try {
    await db.send(
      new TransactWriteItemsCommand({
        TransactItems: [
          {
            Update: {
              TableName: table,
              Key: { pk: { S: key } },
              UpdateExpression: 'SET #at = :now, expiresAt = :expires',
              ConditionExpression: 'attribute_not_exists(pk) OR #at <= :old',
              ExpressionAttributeNames: { '#at': 'at' },
              ExpressionAttributeValues: {
                ':now': { N: String(now) },
                ':old': { N: String(now - 60 * MINUTE) },
                ':expires': expiresIn(1),
              },
            },
          },
          {
            Update: {
              TableName: table,
              Key: { pk: { S: `day#${jstDate(now)}` } },
              UpdateExpression: 'SET expiresAt = :expires ADD #count :one',
              ConditionExpression: 'attribute_not_exists(pk) OR #count < :max',
              ExpressionAttributeNames: { '#count': 'count' },
              ExpressionAttributeValues: {
                ':one': { N: '1' },
                ':max': { N: String(DAILY_MAX) },
                ':expires': expiresIn(2),
              },
            },
          },
        ],
      }),
    );
    return 'send';
  } catch (e) {
    if (e instanceof TransactionCanceledException) {
      const [byKey, byDay] = e.CancellationReasons ?? [];
      if (byKey?.Code === 'ConditionalCheckFailed') return 'within-60min';
      if (byDay?.Code === 'ConditionalCheckFailed') return 'daily-limit';
    }
    throw e; // 競合や混雑。制限と扱うと、通知が失われたことに気づけない
  }
}
