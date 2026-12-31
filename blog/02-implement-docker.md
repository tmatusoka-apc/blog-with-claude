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

応答の例です。

```text
{"error":"internal","requestId":"19a4766a-ff48-46a5-9f8f-51e33fe15dc7"} [500] 2.031805s
```

ログの例です。実際は1行ですが、読みやすいように改行しています。

```json
{
  "time": "2026-12-31T12:24:58.670Z",
  "level": "error",
  "requestId": "19a4766a-ff48-46a5-9f8f-51e33fe15dc7",
  "method": "POST",
  "route": "/todos",
  "status": 500,
  "errorType": "TimeoutError",
  "location": "src/store.ts:51"
}
```

確認する点は3つです。

* 応答とログの`requestId`が一致し、どのリクエストの失敗かを追える
* `errorType`と`location`から、エラーの種類とコードの場所がわかる
* 入力した`fail-test`が、ログに出ていない

このログは、5回目でClaudeに送って一次回答させる予定です。外部に送るため、利用者が入力した内容を含めないようにしています。

【要確認：上の応答とログは、Claudeが実行した結果です。自分で実行した結果に差し替えてください】

### 復旧

DynamoDB Localを再び起動し、登録します。

```bash
docker compose start dynamodb
curl -s -w ' [%{http_code}]\n' -X POST http://127.0.0.1:8080/todos -d '{"title":"after"}'
curl -s http://127.0.0.1:8080/todos
```

アプリを再起動しなくても201が返り、停止する前に登録したToDoも残っています。

### 自動テスト

DynamoDB Localが動いている状態で実行します。

```bash
npm ci
npm test
```

【要確認：自分で実行し、件数と結果を記入。Claudeの実行では61件すべて成功】

コンテナの実行ユーザーやデータの保持など、そのほかの確認は手順書に載せています。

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
