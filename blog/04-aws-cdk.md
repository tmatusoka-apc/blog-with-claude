<!-- タイトル欄に入力：Claude Codeで要件定義から運用保守までやってみる（4）AWS CDKでAWSに移行 -->

## はじめに

こんにちは、クラウド事業部の松岡です。

簡単なToDoアプリを題材に、要件定義から運用保守までをClaude Codeで進める連載の4回目です。【要記入：3回目の記事のURL】では、AWSで動かすための設計と、権限、費用の上限を決めました。

今回は、設計書をもとにAWS CDKのコードをClaude Codeに書かせ、AWSに構築します。2回目にDockerで動かしたアプリを、ソースコードを変えずにLambdaで動かすところまで確認します。

AWSへの反映（deploy）は、Claudeではなく人が実行します。

| 回 | 内容 |
|---|---|
| 1 | アプリの要件定義、設計 |
| 2 | 実装、Dockerでの動作確認 |
| 3 | インフラの要件定義、設計、権限、コスト上限 |
| 4（今回） | AWS CDKでAWSに移行 |
| 5 | 運用、エラー通知とClaudeによる一次回答 |

## この記事で作るもの

* AWSの構成を定義したCDKのコードと自動テスト
* Claude Codeからのdeployと削除を禁止する設定
* Lambdaで動くToDoアプリ

エラーをClaudeに調査させる仕組みも同じコードに含まれ、一緒に作られます。その動作は5回目で扱います。

## 対象読者

* Claude CodeにCDKのコードを書かせたいが、deployは自分で行いたい方
* Dockerで動くアプリを、変更せずにLambdaへ移したい方
* AWS CLIとCDKの基本を知っている方

## 前提条件

* Claude Code、Docker Desktop、Node.js 24、AWS CLIを利用できること
* 東京リージョンで、CDKの初期設定（`cdk bootstrap`）が済んでいること
* CDKでdeployできる権限があること
* Lambdaの同時実行数を、6以上予約できること
* コマンド例はPowerShell形式です。1つのウィンドウで続けて実行します。

AWSの料金が発生します。設計時の見積は月約0.5ドルで、主な内訳はアラーム4つの約0.4ドルと、コンテナイメージの保存の約0.1ドルです。

## ソースコード

本記事で使用するソースコードは[GitHubリポジトリ](https://github.com/tmatusoka-apc/blog-with-claude)で公開しています。

| 種類 | ファイル |
|---|---|
| CDK一式 | [01.ソースコード/infra](https://github.com/tmatusoka-apc/blog-with-claude/tree/main/01.%E3%82%BD%E3%83%BC%E3%82%B9%E3%82%B3%E3%83%BC%E3%83%89/infra) |
| AWSの構成の定義 | [stack.ts](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/01.%E3%82%BD%E3%83%BC%E3%82%B9%E3%82%B3%E3%83%BC%E3%83%89/infra/lib/stack.ts) |
| Claude Codeの禁止設定 | [settings.json](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/.claude/settings.json) |
| 権限表 | [iam.md](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/docs/iam.md) |
| 詳細設計書 | [design-detail-infra.md](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/docs/design-detail-infra.md) |
| 手順書 | [構築](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/02.%E6%89%8B%E9%A0%86%E6%9B%B8/04-1-AWS%E6%A7%8B%E7%AF%89.md)、[動作確認](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/02.%E6%89%8B%E9%A0%86%E6%9B%B8/04-2-AWS%E5%8B%95%E4%BD%9C%E7%A2%BA%E8%AA%8D.md)、[削除](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/02.%E6%89%8B%E9%A0%86%E6%9B%B8/04-3-AWS%E5%89%8A%E9%99%A4.md) |

## 構成

![今回確認する範囲：人がcdk deployでAWSに構築し、署名つきのcurlでFunction URLを呼ぶ。LambdaがDynamoDBを読み書きし、ログをCloudWatch Logsに出す](images/04-aws.png)

図は、今回動作を確認する範囲だけを示しています。全体の構成は3回目の記事に載せています。

ローカルとAWSの違いは、アプリの外側だけです。

| 項目 | ローカル（2回目） | AWS（今回） |
|---|---|---|
| 実行する場所 | Docker | Lambda（同じDockerfileのコンテナ） |
| データベース | DynamoDB Local | DynamoDB |
| 接続先の指定 | 環境変数で指定 | 指定しない（SDKの標準の接続先） |
| 認証情報 | ダミーの値 | Lambdaのロール |
| 呼び出しの制限 | 自分のPCからだけ | IAM認証（署名が必要） |

このアプリは、ふつうのWebサーバーとして作っています。Lambdaで動かすために、Lambda Web Adapterを使います。Lambdaの呼び出しをHTTPのリクエストに変換し、アプリに渡す拡張機能です。2回目の`Dockerfile`に、すでに含めています。

```dockerfile
# Lambda上でだけ動く。ローカルでは何もしない
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:1.1.0 /lambda-adapter /opt/extensions/lambda-adapter
```

## 手順

### 1. Claude Codeからのdeployを禁止する

実装を頼む前に、Claude Codeの設定でdeployと削除を禁止します。`.claude/settings.json`の抜粋です。

```json
{
  "permissions": {
    "deny": [
      "Bash(*cdk deploy*)",
      "Bash(*cdk destroy*)",
      "PowerShell(*cdk deploy*)",
      "PowerShell(*cdk destroy*)"
    ]
  }
}
```

Windowsでは、ClaudeがBashとPowerShellの両方を使う場合があるため、両方に書きます。

この設定は、コマンドの文字列で判定します。別の書き方で実行されることまでは防げないため、Claudeに強い権限の認証情報を渡さないことも必要です。

### 2. 実装を依頼する

2回目と同じスキルに、対象として`infra`を渡します。

```text
/implement infra
```

詳細設計書をもとに、CDKのコード、自動テスト、権限表、手順書が作られます。

### 3. コードの要点を確認する

アプリのLambdaは、`app`フォルダーの`Dockerfile`からイメージを作ります。`stack.ts`の抜粋です。

```typescript
const apiFunction = new lambda.DockerImageFunction(stack, 'Api', {
  functionName: api.functionName,
  role: api.role,
  logGroup: api.logGroup,
  code: lambda.DockerImageCode.fromImageAsset(APP_DIR, { platform: assets.Platform.LINUX_AMD64 }),
  architecture: lambda.Architecture.X86_64,
  memorySize: 512,
  timeout: cdk.Duration.seconds(10),
  reservedConcurrentExecutions: 5,
  environment: {
    TABLE_NAME: todos.tableName,
    PORT: '8080',
    ENABLE_DEBUG_ERROR: debugError.valueAsString,
    AWS_LWA_READINESS_CHECK_PATH: '/healthz',
  },
});
```

`AWS_LWA_READINESS_CHECK_PATH`は、Lambda Web Adapterがアプリの起動を確かめるためのパスです。

権限は、アプリが使う4つのアクションだけを、ToDoテーブルに限って許可します。

```typescript
allow(
  api.role,
  ['dynamodb:PutItem', 'dynamodb:Scan', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem'],
  [todos.tableArn],
);
```

APIのURLはIAM認証にします。URLを知られても、権限のある署名がなければ呼び出せません。

```typescript
const url = apiFunction.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM });
```

### 4. テストと権限の点検

CDKのフォルダーに移動し、AWSの接続先を指定します。

```powershell
cd '<リポジトリの場所>\01.ソースコード\infra'
$env:AWS_PROFILE = '<deployに使うプロファイル名>'
$env:AWS_REGION = 'ap-northeast-1'
aws sts get-caller-identity
```

表示されたアカウントが正しいことを確認します。アカウントIDとARNは公開しません。

次に、テストと権限の点検を実行します。テストではDynamoDB Localを使います。

```powershell
npm ci
docker compose -f ../app/compose.yaml up -d dynamodb
npm test
npm run synth
node ../../.claude/skills/iam-check/scripts/check.mjs cdk.out
```

自動テスト62件がすべて成功し、権限の点検も`検出 0件`でした。テストには、ロールの権限が設計と一致することの確認も含まれています。

### 5. 差分を確認してdeployする

AWSに何が作られるかを確認します。

```powershell
npx cdk diff
```

次に、人の手でdeployします。メールアドレスと自分のARNは、コードに書かず、実行するときに入力します。

```powershell
$mail = Read-Host '通知先のメールアドレス'
$role = Read-Host '本人のARN'
npx cdk deploy --parameters "NotifyEmail=$mail" --parameters "OperatorRoleArn=$role" --parameters "EnableDebugError=true"
```

* `NotifyEmail`は、費用の超過と、通知の失敗を受け取るメールアドレスです。
* `OperatorRoleArn`は、ローカルのClaude Codeに使わせる読み取り用のロールを、引き受けられる相手です。IAMユーザーかロールのARNを指定します。
* `EnableDebugError`は、わざとエラーを起こすAPIを有効にします。5回目の確認で使い、終わったら`false`に戻します。

権限の変更の一覧が表示されたら、権限表と見比べてから`y`を入力します。最後に`ApiUrl`が表示されれば成功です。

deployの後、「AWS Notification - Subscription Confirmation」というメールが届きます。「Confirm subscription」を押すと、通知の失敗をメールで受け取れるようになります。

### 6. 見積と実績を比べる

Claudeの作業時間です。実績は分単位の切り上げで、人がdeployや確認にかけた時間は含みません。

| 作業 | 見積 | 実績 |
|---|---|---|
| CDKの実装、自動テスト、権限表、手順書 | 10分 | 9分 |
| deployの失敗を受けた設計とコードの変更 | 3分 | 1分 |
| 合計 | 13分 | 10分 |

## 動作確認

### 呼び出しの準備

IAM認証のURLを呼ぶには、リクエストに署名が必要です。`curl`の`--aws-sigv4`で署名する関数を作ります。同じウィンドウに、全体をまとめて貼りつけます。

```powershell
$base = (aws cloudformation describe-stacks --stack-name todo-app --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue" --output text).TrimEnd('/')

function Invoke-Todo($Method, $Path, $Json) {
  $c = aws configure export-credentials | ConvertFrom-Json
  $a = @('-s', '-w', '\n%{http_code}\n', '-X', $Method, '--aws-sigv4', 'aws:amz:ap-northeast-1:lambda',
    '--user', "$($c.AccessKeyId):$($c.SecretAccessKey)")
  if ($c.SessionToken) { $a += @('-H', "x-amz-security-token: $($c.SessionToken)") }
  if ($Json) {
    $file = Join-Path $env:TEMP 'todo-body.json'
    [IO.File]::WriteAllText($file, $Json)
    $a += @('-H', 'content-type: application/json', '--data-binary', "@$file")
  }
  curl.exe @a "$base$Path"
}
```

### アプリの操作

ローカルと同じ操作を試します。`<登録したid>`は、登録の応答に含まれる`id`に置き換えます。

```powershell
Invoke-Todo GET /healthz
Invoke-Todo POST /todos '{"title":"buy milk"}'
Invoke-Todo GET /todos
Invoke-Todo PATCH /todos/<登録したid> '{"done":true}'
Invoke-Todo DELETE /todos/<登録したid>
Invoke-Todo POST /todos '{"title":""}'
Invoke-Todo GET /none
```

次の結果になりました。

| 操作 | 結果 |
|---|---|
| 起動の確認 | 200 |
| 登録 | 201 |
| 一覧 | 200 |
| 完了に変更 | 200 |
| 削除 | 204 |
| タイトルを空にして登録 | 400 |
| 存在しないパス | 404 |

アプリのソースコードは、2回目から変えていません。

### 署名なしでは使えないこと

署名をつけずに呼び出します。

```powershell
curl.exe -s -w '\n%{http_code}\n' "$base/todos"
```

403が返り、ToDoは表示されません。

### 400、404、403はエラー調査の対象外

3回目で設計した仕組みは、ログの`level`が`error`のときだけ調査を始めます。

| 結果 | アプリのログ | 調査 |
|---|---|---|
| 400、404 | `info`で残る | 始まらない |
| 403（署名なし） | 残らない。アプリに届く前にAWSが拒否する | 始まらない |
| 500 | `error`で残る | 始まる |

400や404は利用者側の間違いで、アプリは正しく動いています。これらも調査すると、Claudeの利用枠を使い、不要なIssueも増えます。

この表は、設計とコードにもとづく整理です。500で実際に調査が始まることは、5回目で確認します。

## トラブルシューティング

### `OperatorRoleArn`の形式が違うと表示される

1回目のdeployは、次のエラーで失敗しました。

```text
Parameter 'OperatorRoleArn' must match pattern ^arn:aws:iam::[0-9]{12}:role/.+$
```

設計では「自分のロールがある」と決めていましたが、実際に使っていたのはIAMユーザーでした。入力の間違いではなく、設計の前提が違っていたことになります。

IAMユーザーのARNも受け付けるように、設計書とコード、テストを変更しました。指定した1人しか使えない点は変わりません。

```typescript
allowedPattern: '^arn:aws:iam::[0-9]{12}:(role|user)/.+$',
```

変更後も、`get-caller-identity`で`assumed-role`と表示されるARNは使えません。その場合は、IAMの画面で元のロールのARNを確認します。

### `Read-Host`に値を書いてしまった

`Read-Host`の後ろの文字は、入力欄に表示される説明です。ここにメールアドレスを書いても、値としては渡りません。コマンドはそのまま実行し、表示された後に値を入力します。

### `Invoke-Todo`が認識されない

`Invoke-Todo`は、この記事で作る関数です。「呼び出しの準備」のコマンドを先に実行します。ウィンドウを閉じると消えるため、開き直したときは、接続先の指定からやり直します。

## リソースの削除

5回目でも同じ環境を使います。続ける場合は、まだ削除しません。

ここで終える場合は、次のコマンドで削除します。ToDoのデータとログも消え、元に戻せません。

```powershell
npx cdk destroy
```

CDKがアップロードしたコンテナイメージなどは、このコマンドでは消えません。[削除の手順書](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/02.%E6%89%8B%E9%A0%86%E6%9B%B8/04-3-AWS%E5%89%8A%E9%99%A4.md)に、この仕組みのものだけを選んで消す方法を載せています。

## おわりに

Claude Codeが書いたCDKのコードを人がdeployし、ローカルで動かしたアプリを、ソースコードを変えずにLambdaで動かせました。deployして初めて、設計の前提の間違いも1つ見つかりました。

【要記入：自分でdeployした感想。Claudeに任せた部分と、自分で確認した部分についてなど】

次回は、わざとエラーを起こし、Claudeが調査してGitHubに結果を残すまでを確認します。

## 参考リンク

* [AWS CDK](https://docs.aws.amazon.com/cdk/v2/guide/home.html)
* [Lambda Web Adapter](https://github.com/awslabs/aws-lambda-web-adapter)
* [Lambda Function URLの認証](https://docs.aws.amazon.com/lambda/latest/dg/urls-auth.html)
* [Claude Codeの権限の設定](https://code.claude.com/docs/en/permissions)
* [curlの`--aws-sigv4`](https://curl.se/docs/manpage.html#--aws-sigv4)
