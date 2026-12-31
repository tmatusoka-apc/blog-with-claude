import { randomUUID } from 'node:crypto';
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { StoreError } from './log.js';

const OPERATION_TIMEOUT_MS = 8000;

export interface Todo {
  id: string;
  title: string;
  done: boolean;
  createdAt: string;
}

export type Store = ReturnType<typeof createStore>;

export function createClient(options: { endpoint?: string } = {}): DynamoDBClient {
  return new DynamoDBClient({
    ...options,
    maxAttempts: 2,
    requestHandler: {
      connectionTimeout: 1000,
      requestTimeout: 2000,
      throwOnRequestTimeout: true, // なければ警告だけで待ち続ける
    },
  });
}

function toTodo(item: Record<string, unknown>): Todo {
  const { id, title, done, createdAt } = item as unknown as Todo;
  return { id, title, done, createdAt };
}

function compare(a: Todo, b: Todo): number {
  const [x, y] = a.createdAt === b.createdAt ? [a.id, b.id] : [a.createdAt, b.createdAt];
  return x < y ? -1 : x > y ? 1 : 0;
}

// 例外は操作ごとに包む。SDKの例外だけでは、失敗した操作の行がログに残らない
export function createStore(client: DynamoDBClient, tableName: string) {
  const db = DynamoDBDocumentClient.from(client);
  const limit = () => ({ abortSignal: AbortSignal.timeout(OPERATION_TIMEOUT_MS) });

  return {
    async create(title: string): Promise<Todo> {
      const todo: Todo = { id: randomUUID(), title, done: false, createdAt: new Date().toISOString() };
      try {
        await db.send(new PutCommand({ TableName: tableName, Item: todo }), limit());
        return todo;
      } catch (e) {
        throw new StoreError('create', e);
      }
    },

    async list(): Promise<Todo[]> {
      const options = limit();
      const todos: Todo[] = [];
      let next: Record<string, unknown> | undefined;
      try {
        do {
          const page = await db.send(
            new ScanCommand({ TableName: tableName, ConsistentRead: true, ExclusiveStartKey: next }),
            options,
          );
          todos.push(...(page.Items ?? []).map(toTodo));
          next = page.LastEvaluatedKey;
        } while (next);
        return todos.sort(compare);
      } catch (e) {
        throw new StoreError('list', e);
      }
    },

    async setDone(id: string, done: boolean): Promise<Todo | null> {
      try {
        const result = await db.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { id },
            UpdateExpression: 'SET #done = :done',
            ConditionExpression: 'attribute_exists(id)',
            ExpressionAttributeNames: { '#done': 'done' },
            ExpressionAttributeValues: { ':done': done },
            ReturnValues: 'ALL_NEW',
          }),
          limit(),
        );
        return toTodo(result.Attributes ?? {});
      } catch (e) {
        if (e instanceof ConditionalCheckFailedException) return null;
        throw new StoreError('setDone', e);
      }
    },

    async remove(id: string): Promise<boolean> {
      try {
        await db.send(
          new DeleteCommand({ TableName: tableName, Key: { id }, ConditionExpression: 'attribute_exists(id)' }),
          limit(),
        );
        return true;
      } catch (e) {
        if (e instanceof ConditionalCheckFailedException) return false;
        throw new StoreError('remove', e);
      }
    },
  };
}
