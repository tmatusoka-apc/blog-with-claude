import { gzipSync } from 'node:zlib';
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { type Notice, parseEvent } from '../notify/event.ts';

export const MINUTE = 60_000;
export const T0 = Date.parse('2027-01-01T01:00:00Z'); // 日本時間 10:00
export const REQUEST_ID = '00000000-0000-4000-8000-000000000001';

// DynamoDB Local（01.ソースコード/app の compose.yaml）
export const db = new DynamoDBClient({
  endpoint: 'http://127.0.0.1:8000',
  region: 'ap-northeast-1',
  credentials: { accessKeyId: 'dummy', secretAccessKey: 'dummy' },
});

export async function createNoticeTable(): Promise<string> {
  const TableName = `infra-test-${crypto.randomUUID()}`;
  await db.send(
    new CreateTableCommand({
      TableName,
      BillingMode: 'PAY_PER_REQUEST',
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }],
      AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }],
    }),
  );
  return TableName;
}

export const deleteTable = (TableName: string) => db.send(new DeleteTableCommand({ TableName }));

// アプリが出すエラーログ（app/src/app.ts と log.ts の形）
export const appLog = (over: Record<string, unknown> = {}) => ({
  time: '2027-01-01T00:00:00.000Z',
  level: 'error',
  requestId: REQUEST_ID,
  method: 'POST',
  route: '/debug/error',
  status: 500,
  errorType: 'DebugError',
  location: 'src/app.ts:61',
  ...over,
});

export const startupLog = () =>
  appLog({
    requestId: null,
    method: null,
    route: null,
    status: null,
    errorType: 'ConfigError',
    location: 'src/config.ts:13',
  });

export const logEvent = (messages: (object | string)[], messageType = 'DATA_MESSAGE') => ({
  awslogs: {
    data: gzipSync(
      JSON.stringify({
        messageType,
        owner: '000000000000',
        logGroup: '/aws/lambda/todo-app-api',
        logEvents: messages.map((m) => ({ message: typeof m === 'string' ? m : JSON.stringify(m) })),
      }),
    ).toString('base64'),
  },
});

export const alarmEvent = (alarmName: string, value = 'ALARM') => ({
  source: 'aws.cloudwatch',
  alarmArn: `arn:aws:cloudwatch:ap-northeast-1:000000000000:alarm:${alarmName}`,
  accountId: '000000000000',
  time: '2027-01-01T00:00:00.000+0000',
  alarmData: { alarmName, state: { value, reason: 'SECRET-REASON' } },
});

export const notice = (event: unknown): Notice => parseEvent(event)[0]!;
