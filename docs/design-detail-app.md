# アプリ詳細設計：簡易ToDo

状態: 承認済み（2026-12-26）
上位文書: `docs/requirements-app.md`、`docs/design-basic-app.md`（ともに承認済み）

## ファイル構成
```
01.ソースコード/app/
├─ src/
│  ├─ main.ts        起動、終了
│  ├─ app.ts         API、共通のエラー処理、リクエストログ
│  ├─ config.ts      環境変数の読み取り
│  ├─ validate.ts    入力チェック
│  ├─ store.ts       DynamoDBの操作
│  └─ log.ts         ログ出力、例外の種類と発生箇所の抽出、未捕捉の例外
├─ scripts/create-table.ts   ローカルとテスト用のテーブル作成
├─ test/             api / log / validate / config のテスト
├─ Dockerfile、dynamodb.Dockerfile、compose.yaml、.dockerignore
└─ package.json、package-lock.json、tsconfig.json、tsconfig.build.json
```

## 固定するバージョン（2026-12-26時点）
| 対象 | バージョン |
|---|---|
| Nodeイメージ | `node:24.24.0-trixie-slim` |
| Lambda Web Adapter | `public.ecr.aws/awsguru/aws-lambda-adapter:1.1.0` |
| DynamoDB Local | `amazon/dynamodb-local:3.3.2` |
| hono / @hono/node-server | 5.0.6 / 2.2.0 |
| @aws-sdk/client-dynamodb / lib-dynamodb | 3.1197.0 |
| typescript / vitest | 7.1.2 / 5.1.2 |
| @types/node | 24.19.5 |

`package.json` は範囲指定なし、導入は `npm ci`。

## 関数
| ファイル | 関数 | 動作 |
|---|---|---|
| config | `loadConfig(env)` | `{ tableName, port, debugError }` を返す。`TABLE_NAME` が空、`PORT` が1〜65535の整数でなければ `ConfigError`。`PORT` が未設定か空なら8080 |
| validate | `parseTitle(body)` | 正しければ前後の空白を除いた文字列、不正なら `null` |
| validate | `parseDone(body)` | 正しければ真偽値、不正なら `null` |
| validate | `isUuid(id)` | UUID形式か |
| store | `createClient(options = {})` | 「待ち時間」の設定でDynamoDBクライアントを作る。`main.ts` は引数なしで呼び、接続先とリージョンはSDKが環境変数から読む。テストは `{ endpoint }` で接続先を指定 |
| store | `createStore(client, tableName)` | 以下4つの操作を持つ `store` を返す |
| store | `create(title)` | 作成したToDoを返す |
| store | `list()` | 全件を作成日時の順で返す。同時刻は `id` 順 |
| store | `setDone(id, done)` | 更新後のToDo、対象なしは `null` |
| store | `remove(id)` | 削除したら `true`、対象なしは `false` |
| log | `errorType(e)` / `location(e)` | 下記「ログ」 |
| log | `installFatalHandler()` | `uncaughtException` を受け、`error` を1行出して終了コード1。`main.ts` が最初に呼ぶ |
| app | `createApp(store, config)` | HonoのアプリをつくるだけでHTTPサーバーは起動しない |

- 文字数は `[...title].length` で数える
- 本文は文字列で受け取り `JSON.parse` する。失敗、オブジェクト以外は400。Content-Typeは問わない
- 未知の項目は無視

## DynamoDBの操作
| 処理 | コマンド | 指定 |
|---|---|---|
| 登録 | PutItem | 条件なし |
| 一覧 | Scan | `ConsistentRead: true`。`LastEvaluatedKey` がなくなるまで繰り返す |
| 完了切替 | UpdateItem | 条件 `attribute_exists(id)`、`ReturnValues: ALL_NEW` |
| 削除 | DeleteItem | 条件 `attribute_exists(id)` |

- 登録に条件をつけない理由：SDKの再試行は同じ `id` と内容を送るため、結果は変わらない。条件をつけると、成功後に応答だけ失われた場合に500となる
- 削除は、成功後に応答だけ失われて再試行すると404になる。削除自体は完了しているため許容
- 応答の項目は `id`、`title`、`done`、`createdAt` の4つだけ
- 完了切替と削除の `ConditionalCheckFailedException` は「対象なし」として扱う。その他の例外は `StoreError` で包んで投げ直す。操作ごとの関数内で包み、`location` で失敗した操作を判別できるようにする
- `StoreError` で包む理由：SDKの接続エラーのスタックには自分のコードの行が残らない（実験で確認）

### 待ち時間
| 設定 | 値 |
|---|---|
| `connectionTimeout` | 1000ミリ秒 |
| `requestTimeout` | 2000ミリ秒 |
| `throwOnRequestTimeout` | `true` |
| `maxAttempts` | 2（最初の1回＋再試行1回） |
| `abortSignal` | 操作ごとに8000ミリ秒。一覧は全ページの合計 |

- `throwOnRequestTimeout` は必須。なければ警告を出すだけで待ち続ける（実験で確認）
- 1回の通信は、再試行を含めて約6秒が上限（(1＋2)秒×2回と短い待ち時間）
- 操作全体は8秒で打ち切り、500とエラーログを出す。複数ページの一覧も対象
- Lambdaのタイムアウトは10秒とし、3記事目の設計に引き継ぐ

## API共通の処理
1. UUIDで `requestId` を発行
2. 各APIを実行
3. 例外は500 `internal`
4. リクエストごとにログを1行出力

| 状況 | ステータス | `error` |
|---|---|---|
| 入力が不正 | 400 | `invalid_request` |
| 対象なし、UUID形式でない、定義のないパスやメソッド、検証用エラーが無効 | 404 | `not_found` |
| 想定外の例外 | 500 | `internal` |

- PATCHの確認順：ID形式（404）→ 本文（400）→ 対象の有無（404）
- `/debug/error` は有効時だけ登録し、`DebugError` を投げる。無効時は定義のないパスと同じ扱い

## ログ
```json
{"time":"2026-12-26T09:00:00.000Z","level":"error","requestId":"…","method":"POST","route":"/todos","status":500,"errorType":"ECONNREFUSED","location":"src/store.ts:42"}
{"time":"2026-12-26T09:00:01.000Z","level":"info","requestId":"…","method":"GET","route":"/todos","status":200}
```

- `errorType` と `location` は `error` だけに出す。`info`（400、404を含む）では項目ごと省略

- `route`：`hono/route` の `routePath(c, -1)`。定義のないパスは `unmatched`
- `errorType`：`StoreError` は元の例外を見る。`name` を使う。`name` が `Error` か `AggregateError` なら `code` を優先し、なければ `name`
- `location`：
  1. `stack` からメッセージの終わりまでを取り除く。見つからなければ `unknown`
  2. `node_modules` を含む行を除き、残りから最初の `src/<ファイル名>.ts:<行>` を取り出す。なければ `unknown`
- `Error` 以外の値が投げられた場合は、`errorType`、`location` とも `unknown`
- `node --enable-source-maps` で起動し、TypeScriptの行を得る
- 抽出の基本動作は実験で確認済み。`node_modules` の除外と `AggregateError` の扱いは実装時のテストで確認。メッセージに偽のスタックを入れても誤検出しない

### 起動と終了
- 起動失敗：`error` を1行出し、終了コード1
- `uncaughtException`：同じ。未処理のPromise例外も、Nodeの既定によりここで受ける
- 出力の完了後に終了し、ログの欠落を防ぐ
- `SIGTERM`：新規の受付を止めて終了コード0

## ビルドと起動
| 項目 | 内容 |
|---|---|
| `tsconfig.json` | `src`、`scripts`、`test` の型検査だけ（`noEmit`） |
| `tsconfig.build.json` | `src` だけを `dist` に出力。`rootDir` は `src`、ソースマップあり |
| `npm run build` | `tsc -p tsconfig.build.json` |
| `npm test` | 型検査 → ビルド → `vitest run` |
| アプリの起動 | `node --enable-source-maps dist/main.js` |
| テーブル作成 | `node scripts/create-table.ts`。Node 24の型除去で直接実行し、`src` を読み込まない |

## Docker
### Dockerfile
| 段階 | 内容 |
|---|---|
| build | `npm ci`、`npm run build` |
| deps | `npm ci --omit=dev` |
| 本番 | buildの `dist`、depsの `node_modules`、`package.json` だけをコピー。Web Adapterを `/opt/extensions/lambda-adapter` に配置。`USER node`、`NODE_ENV=production` |

- `CMD ["node","--enable-source-maps","dist/main.js"]`。`SIGTERM` を直接受け取るため `npm start` は使わない
- `.dockerignore`：`node_modules`、`dist`、`.env*`、`.git`、`test`

### dynamodb.Dockerfile
- 公式イメージの既定ユーザーのまま、保存先 `/home/dynamodblocal/data` を作成
- 空の名前つきボリュームは、この保存先の所有者を引き継ぐ。rootでの実行を避けるための対応

### compose.yaml
| サービス | イメージ | ユーザー | 内容 |
|---|---|---|---|
| dynamodb | `dynamodb.Dockerfile` | 既定（root以外） | `-jar DynamoDBLocal.jar -sharedDb -dbPath ./data`。`127.0.0.1:8000` だけに公開 |
| init | Dockerfileのbuild段階 | `node` を指定 | テーブルがなければ作成し、あれば何もせず終了 |
| app | Dockerfileの本番段階 | `node` | `init` の正常終了後に起動。`127.0.0.1:8080` だけに公開 |

| 環境変数 | init | app | 自動テスト |
|---|---|---|---|
| `TABLE_NAME` | `todos` | `todos` | テストごとに生成し、引数で渡す |
| `AWS_ENDPOINT_URL_DYNAMODB` | `http://dynamodb:8000` | 同左 | `http://127.0.0.1:8000` |
| `AWS_REGION` | `ap-northeast-1` | 同左 | 同左 |
| `AWS_ACCESS_KEY_ID`、`AWS_SECRET_ACCESS_KEY` | `dummy` | 同左 | 同左 |
| `ENABLE_DEBUG_ERROR` | — | `${ENABLE_DEBUG_ERROR:-false}` | `config` の引数で渡す |

- テーブルのキーは `id`（文字列）、オンデマンド課金の指定
- `init` はdynamodbの起動を待つため、接続を最大30秒再試行。超えたら終了コード1

## テスト
| ID | 対象 | 内容 | 自動 |
|---|---|---|---|
| T-01 | F-01 | 登録すると201、一覧が1件増える | ○ |
| T-02 | F-02 | 空、空白のみ、101文字は400で件数が変わらない。1文字、100文字、絵文字100個は201 | ○ |
| T-03 | F-03 | 0件で空の一覧。`createdAt` の異なるデータを直接投入し、作成順を確認。余分な属性で約300KBにした5件（計1MB超）でも全件返り、余分な属性は応答に出ない | ○ |
| T-04 | F-04 | 完了→未完了に変更し、一覧でも一致。真偽値以外は400 | ○ |
| T-05 | F-05 | 削除で204、一覧に出ない | ○ |
| T-06 | F-06 | PATCHとDELETEの両方で、存在しないUUID、UUID形式でないIDは404 | ○ |
| T-07 | F-07 | DynamoDBに接続できない状態でも200 | ○ |
| T-08 | F-08 | 有効で500。未設定、`false`、`TRUE` は404 | ○ |
| T-09 | N-04 | 目印を正常な登録、不正なJSON、型違い、接続できない状態の登録、パスに入れ、標準出力と標準エラーに0件 | ○ |
| T-10 | N-05 | F-08、接続エラー、起動失敗のログが1行のJSONで、必須項目がそろう。`location` が `src/` で始まる | ○ |
| T-11 | N-06 | 500の応答が `error` と `requestId` だけ | ○ |
| T-12 | 待ち時間 | 応答しないサーバー、ヘッダーだけ返して止まるサーバーに接続し、どちらも10秒未満で500 | ○ |
| T-13 | N-01 | `src` に `NODE_ENV`、`AWS_LAMBDA_` などの環境判定が0件 | ○ |
| T-14 | N-02 | アプリのコンテナを再作成しても一覧が同じ。全体の再起動でも同じ | 手順書 |
| T-15 | N-03 | ソース、イメージ、ログに秘密情報が0件（`dummy` を除く） | 手順書 |
| T-16 | N-07 | `app`、`init`、`dynamodb` の実行ユーザーがroot以外 | 手順書 |
| T-17 | 起動と終了 | 起動失敗と未捕捉の例外は1行のJSONを出して終了コード1 | ○ |
| T-18 | 起動と終了 | `SIGTERM` で終了コード0 | 手順書 |

- 自動テストはDynamoDB Localを起動して `npm test`。N-08は全件成功で合格
- APIテストは、テスト用の接続先を設定した `client` を `createStore` に渡し、HTTPサーバーを起動せずに実行
- 接続できない状態は閉じたポート、応答しない状態はテスト内で起動したサーバーを接続先にする
- T-09、T-10、T-17の出力確認は、ビルド済みのアプリを別プロセスで動かす。未捕捉の例外は、テスト用のファイルから `installFatalHandler()` を呼んで起こす
- T-03とT-12は制限時間を30秒に延長
- `SIGTERM` はWindowsで正しく試せないため、コンテナの停止で確認
- テストごとに別のテーブルを作り、並列でも干渉させない
- 手順書は `02.手順書/` に置く

## 実装時の確認結果（2026-12-31）
- 自動テスト：全件成功。Docker上の確認（T-14〜T-16、T-18）：すべて合格
- DynamoDB Localのボリューム：root以外で書き込み可能
- 応答の本文が途中で止まる場合：`requestTimeout` では打ち切られず、8秒の `abortSignal` で500になる。`errorType` は `ECONNRESET`

## 未検証
- Lambda上の動作、Web Adapterと `USER node` の組み合わせ（4記事目）

## レビュー記録
- 2026-12-26 `reviewer`：条件付き合格（重大0、重要4、軽微9）。13件すべて反映、再レビューは未実施

## 参照
- 接続設定の書き方: https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/node-configuring-maxsockets.html
- DynamoDB Local: https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.UsageNotes.html
- Lambda Web Adapter: https://github.com/awslabs/aws-lambda-web-adapter
