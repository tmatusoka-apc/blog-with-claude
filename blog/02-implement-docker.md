<!-- タイトル欄に入力：Claude Codeで要件定義から運用保守までやってみる（2）実装とDockerでの動作確認 -->

## はじめに

こんにちは、クラウド事業部の松岡です。

簡単なToDoアプリを題材に、要件定義から運用保守までをClaude Codeで進める連載の2回目です。【要記入：1回目の記事のURL】では、要件定義書と設計書を作りました。

今回は、設計書をもとにアプリを実装し、Dockerで動かします。正常に動くことだけでなく、データベースを止めて、わざと登録を失敗させるところまで確認します。

| 回 | 内容 |
|---|---|
| 1 | アプリの要件定義、設計 |
| 2（今回） | 実装、Dockerでの動作確認 |
| 3 | インフラの要件定義、設計、権限、コスト上限 |
| 4 | AWS CDKでAWSに移行 |
| 5 | 運用、エラー通知とClaudeによる一次回答 |

## この記事で作るもの

* 実装の手順を書いたスキル
* ToDoアプリ（APIのみ、画面なし）
* DockerでアプリとDynamoDB Localを動かす環境
* 自動テストと、手動で確認するための手順書

## 対象読者

* Claude Codeに、設計書をもとに実装させたい方
* DynamoDBを使うアプリを、AWSに接続せずに試したい方
* Dockerの基本的なコマンドを知っている方

## 前提条件

* Claude Codeを利用できること
* Docker Desktopが起動していること
* Node.js 24（自動テストを実行する場合）
* コマンド例はBash形式です。WindowsではGit Bashなどで実行してください。

AWSには接続しないため、AWSの料金は発生しません。

## ソースコード

本記事で使用するソースコードは[GitHubリポジトリ](https://github.com/tmatusoka-apc/blog-with-claude)で公開しています。

| 種類 | ファイル |
|---|---|
| アプリ | [01.ソースコード/app](https://github.com/tmatusoka-apc/blog-with-claude/tree/main/01.%E3%82%BD%E3%83%BC%E3%82%B9%E3%82%B3%E3%83%BC%E3%83%89/app) |
| Dockerの構成 | [compose.yaml](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/01.%E3%82%BD%E3%83%BC%E3%82%B9%E3%82%B3%E3%83%BC%E3%83%89/app/compose.yaml) |
| 実装のスキル | [implement/SKILL.md](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/.claude/skills/implement/SKILL.md) |
| 詳細設計書 | [design-detail-app.md](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/docs/design-detail-app.md) |
| 動作確認の手順書 | [02-ローカル動作確認.md](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/02.%E6%89%8B%E9%A0%86%E6%9B%B8/02-%E3%83%AD%E3%83%BC%E3%82%AB%E3%83%AB%E5%8B%95%E4%BD%9C%E7%A2%BA%E8%AA%8D.md) |

## 構成

![コンテナの構成：initがテーブルを作成した後、appがDynamoDB Localに読み書きする。データはボリュームに保存する](images/02-containers.png)

3つのコンテナを使います。

| コンテナ | 役割 |
|---|---|
| dynamodb | DynamoDB Local。AWSのDynamoDBの代わりにローカルで動くデータベース |
| init | テーブルを作成して終了 |
| app | ToDoアプリ |

テーブルの作成をアプリから分けたのは、アプリに作成の権限を持たせないためです。

## 手順

### 1. 実装のスキルを作成

1回目と同じように、作業の手順をスキルにします。`.claude/skills/implement/SKILL.md`の禁止事項の抜粋です。

```markdown
## 禁止
- テストを通すために、テストの条件を緩める、対象から外す
- 秘密情報をコード、テスト、ログに書く
- AWS上の変更、deploy
```

「詳細設計書が承認済みでなければ中止する」という条件も入れています。

### 2. 実装を依頼

Claude Codeに実装を依頼します。

```text
/implement app
```

設計書でファイルの構成、関数、使うバージョンまで決めているため、Claudeはその内容に沿ってコードとテストを作ります。今回、設計の変更はありませんでした。

### 3. ソースを変えずにAWSへ移すための設定

DynamoDBの接続先は、環境変数だけで切り替えます。`compose.yaml`の抜粋です。

```yaml
x-aws-env: &aws-env
  TABLE_NAME: todos
  AWS_ENDPOINT_URL_DYNAMODB: http://dynamodb:8000
  AWS_REGION: ap-northeast-1
  # DynamoDB Local用のダミー値。AWSでは設定しない
  AWS_ACCESS_KEY_ID: dummy
  AWS_SECRET_ACCESS_KEY: dummy
```

AWSでは`AWS_ENDPOINT_URL_DYNAMODB`とダミーのキーを設定しません。アプリのコードに「ローカルなら」「AWSなら」という分岐はありません。

### 4. セキュリティの設定

コンテナは、管理者（root）以外のユーザーで動かします。`Dockerfile`の抜粋です。

```dockerfile
USER node
EXPOSE 8080
CMD ["node", "--enable-source-maps", "dist/main.js"]
```

ポートの公開先は`127.0.0.1`に限定し、同じネットワークのほかのPCから接続できないようにします。

```yaml
    ports:
      - 127.0.0.1:8080:8080
```

### 5. 起動

リポジトリの`01.ソースコード/app`で実行します。

```bash
docker compose up -d --build
```

### 6. 見積と実績を記録

Claudeの作業時間です。実績は分単位の切り上げで、人の確認にかけた時間は含みません。

| 作業 | 見積 | 実績 |
|---|---|---|
| 実装、自動テスト、Docker上の確認 | 10分 | 5分 |

## 動作確認

### 基本の操作

登録して、一覧に出ることを確認します。

```bash
curl -s http://127.0.0.1:8080/healthz
curl -s -X POST http://127.0.0.1:8080/todos -d '{"title":"buy milk"}'
curl -s http://127.0.0.1:8080/todos
```

一覧には、登録したToDoが次の形で返ります。

```json
{"items":[{"id":"（UUID）","title":"buy milk","done":false,"createdAt":"（登録日時）"}]}
```

返ってきた`id`を使って、完了に変更します。

```bash
curl -s -X PATCH http://127.0.0.1:8080/todos/（登録したid） -d '{"done":true}'
```

アプリのログは、次のコマンドで確認できます。

```bash
docker compose logs --no-log-prefix app
```

次は、「test」というToDoを登録し、完了に変更して、一覧を表示したときの実際のログです。

```json
{"time":"2026-12-31T12:19:00.649Z","level":"info","requestId":"00054cbc-b409-4871-b7da-59b5030dda84","method":"POST","route":"/todos","status":201}
{"time":"2026-12-31T12:19:11.077Z","level":"info","requestId":"0d2274a8-109c-47c8-b70e-b2ea27b1fb2e","method":"PATCH","route":"/todos/:id","status":200}
{"time":"2026-12-31T12:19:15.333Z","level":"info","requestId":"eff09190-cde7-4e2e-8b4e-5791da764296","method":"GET","route":"/todos","status":200}
```

登録したタイトルは、ログに出ていません。完了に変更したときのパスも、実際の`id`ではなく`/todos/:id`と記録されています。

### 登録の失敗：入力の間違い

タイトルを空にして登録します。

```bash
curl -s -w ' [%{http_code}]\n' -X POST http://127.0.0.1:8080/todos -d '{"title":""}'
```

`invalid_request`というエラーと、400が返ります。利用者側の間違いなので、アプリのログには`error`ではなく`info`で記録します。

### 登録の失敗：データベースの停止

次に、DynamoDB Localを止めてから登録します。

```bash
docker compose stop dynamodb
curl -s -w ' [%{http_code}] %{time_total}s\n' -X POST http://127.0.0.1:8080/todos -d '{"title":"fail-test"}'
docker compose logs --no-log-prefix --tail 1 app
```

実際の応答です。約2秒で500が返りました。

```text
{"error":"internal","requestId":"6fee1cfe-7397-4fae-b254-1cd73e32c601"} [500] 2.048583s
```

そのときのログです。実際は1行ですが、読みやすいように改行しています。

```json
{
  "time": "2026-12-31T12:52:28.154Z",
  "level": "error",
  "requestId": "6fee1cfe-7397-4fae-b254-1cd73e32c601",
  "method": "POST",
  "route": "/todos",
  "status": 500,
  "errorType": "TimeoutError",
  "location": "src/store.ts:51"
}
```

確認する点は3つです。

* 応答とログの`requestId`が一致し、どのリクエストの失敗かを追える
* `errorType`と`location`から、エラーの種類とコードの場所がわかる。`errorType`は、接続できない原因によって変わる
* 入力した`fail-test`が、ログに出ていない

このログは、5回目でClaudeに送って一次回答させる予定です。外部に送るため、利用者が入力した内容を含めないようにしています。

### 復旧

DynamoDB Localを再び起動し、数秒待ってから登録します。

```bash
docker compose start dynamodb
sleep 3
curl -s -w ' [%{http_code}]\n' -X POST http://127.0.0.1:8080/todos -d '{"title":"after"}'
curl -s http://127.0.0.1:8080/todos
```

アプリを再起動しなくても201が返り、停止する前に登録したToDoも残っています。

### 自動テスト

DynamoDB Localが動いている状態で、起動と同じ`01.ソースコード/app`で実行します。

```bash
npm ci
npm test
```

61件のテストがすべて成功しました。応答しないデータベースに接続した場合に、10秒未満で500を返すことも、このテストで確認しています。

コンテナの実行ユーザーやデータの保持など、そのほかの確認は手順書に載せています。

## トラブルシューティング

### `no configuration file provided: not found`と表示される

`docker compose`を、`compose.yaml`のないフォルダーで実行したときに出ました。このときDynamoDB Localは止まっておらず、失敗するはずの登録が成功しました。

`01.ソースコード/app`に移動してから実行します。同じ場所で実行しないと、`npm ci`と`npm test`も失敗します。

### DynamoDB Localを起動した直後の登録が失敗する

`docker compose start dynamodb`のすぐ後に登録すると、500が返りました。ログの`errorType`は`ECONNREFUSED`で、停止中の`TimeoutError`とは違います。

コンテナは起動していても、DynamoDB Localがまだ接続を受け付けていない状態でした。数秒待つと接続できるようになり、アプリの再起動は不要でした。

## リソースの削除

AWSのリソースは作成していません。ローカルのコンテナは、次のコマンドで削除します。

```bash
docker compose down
```

登録したデータも消す場合は、`-v`をつけます。

```bash
docker compose down -v
```

## おわりに

設計書をもとにアプリを実装し、Docker上で正常な操作と登録の失敗を確認しました。失敗したときに何がログに残るかを先に見ておくと、運用の準備がしやすくなります。

【要記入：手動で確認した感想。気になった点、わかりにくかった点など】

Lambda上での動作は、まだ確認していません。次回は、AWS側の要件定義と設計です。必要な権限とコストの上限を決めます。

## 参考リンク

* [DynamoDB Localの使用上の注意](https://docs.aws.amazon.com/ja_jp/amazondynamodb/latest/developerguide/DynamoDBLocal.UsageNotes.html)
* [AWS SDKのサービス別エンドポイント](https://docs.aws.amazon.com/ja_jp/sdkref/latest/guide/feature-ss-endpoints.html)
* [Docker Compose](https://docs.docker.com/compose/)
* [Hono](https://hono.dev/)
