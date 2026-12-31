// ローカルとテスト用。AWSのテーブルはCDKで作成する
import { setTimeout as sleep } from 'node:timers/promises';
import { CreateTableCommand, DynamoDBClient, DynamoDBServiceException, ResourceInUseException } from '@aws-sdk/client-dynamodb';

const RETRY_LIMIT_MS = 30_000;

export async function createTable(client: DynamoDBClient, tableName: string): Promise<void> {
  const deadline = Date.now() + RETRY_LIMIT_MS;
  for (;;) {
    try {
      await client.send(
        new CreateTableCommand({
          TableName: tableName,
          BillingMode: 'PAY_PER_REQUEST',
          KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
          AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
        }),
      );
      return;
    } catch (e) {
      if (e instanceof ResourceInUseException) return; // 作成済み
      const isConnectionError = !(e instanceof DynamoDBServiceException);
      if (!isConnectionError || Date.now() > deadline) throw e;
      await sleep(500);
    }
  }
}

if (import.meta.main) {
  const tableName = process.env.TABLE_NAME;
  if (!tableName) throw new Error('TABLE_NAME is required');
  await createTable(new DynamoDBClient({}), tableName);
  console.log(`table ready: ${tableName}`);
}
