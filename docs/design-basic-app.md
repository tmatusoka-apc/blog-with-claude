# アプリ基本設計：簡易ToDo

状態: 承認済み（2026-12-26）
上位文書: `docs/requirements-app.md`（承認済み）

## 構成
```mermaid
flowchart LR
  subgraph local[ローカル：Docker Compose]
    C1[curl / テスト] --> A1[アプリ :8080] --> D1[(DynamoDB Local)]
    I[テーブル作成 1回だけ] --> D1
  end
  subgraph aws[AWS：4記事目で構築]
    C2[署名つきリクエスト] --> U[Function URL IAM認証] --> L[Lambda：Web Adapter＋同じアプリ] --> D2[(DynamoDB)]
  end
```

- アプリは通常のHTTPサーバー。Lambda専用のコードを書かない
- Web AdapterはLambda上でイベントをHTTPに変換する。同じイメージがローカルでも動く
- テーブル作成はアプリの外で行い、アプリに作成権限を持たせない

## 使用技術
| 用途 | 採用 | 理由 | 見送った案 |
|---|---|---|---|
| 言語 | TypeScript（Node.js 24） | 決定済み | — |
| HTTP | Hono | 小さく、サーバーを起動せずにテストできる | Express：この規模では利点が少ない |
| Lambda対応 | Lambda Web Adapter | ソースを変えずに移行できる | Lambda専用ハンドラー：環境ごとにコードが分かれる |
| データ | DynamoDB | 使った分の課金、ローカル版がある | RDS：常時費用がかかり、デモには過剰 |
| テスト | Vitest | TypeScriptを追加設定なしで実行できる | — |

バージョンは詳細設計で固定する。

## API
| メソッド | パス | 入力 | 成功 | 失敗 | 要件 |
|---|---|---|---|---|---|
| POST | `/todos` | `{"title": "牛乳を買う"}` | 201、作成したToDo | 400 | F-01, F-02 |
| GET | `/todos` | — | 200、`{"items": [...]}` | — | F-03 |
| PATCH | `/todos/{id}` | `{"done": true}` | 200、更新後のToDo | 400, 404 | F-04, F-06 |
| DELETE | `/todos/{id}` | — | 204 | 404 | F-05, F-06 |
| GET | `/healthz` | — | 200、`{"status": "ok"}` | — | F-07 |
| POST | `/debug/error` | — | 500（有効時） | 404（無効時） | F-08 |

- タイトルは前後の空白を除いた値を検査し、その値を保存。1〜100文字、文字数はコードポイント単位（絵文字の多くは1文字）
- `{id}` がUUID形式でなければ、DynamoDBを呼ばずに404
- 想定外の例外は全API共通で500。DynamoDBの接続不可、権限不足、応答なしを含む
- JSONとして読めない入力、型の違いは400
- 完了状態は反転ではなく値を指定。再送しても結果が変わらない
- エラー応答は `{"error": "コード", "requestId": "..."}` のみ（N-06）
- `/healthz` はDynamoDBに接続しない。データベースの障害でアプリの起動判定を失敗させないため

## データ
テーブル1つ。パーティションキーは `id`、ソートキーなし。

| 属性 | 型 | 内容 |
|---|---|---|
| id | 文字列 | UUID |
| title | 文字列 | 1〜100文字 |
| done | 真偽値 | 初期値 false |
| createdAt | 文字列 | 作成日時（UTC、ISO 8601） |

- 一覧はScan（`ConsistentRead: true`）で全件を取得し、作成日時の順で返す。1回で取得しきれない場合は続きも読む
- 強い整合性の読み取りにより、登録・更新・削除の直後の一覧にも結果が反映される。読み取り費用は既定の2倍
- Scanは件数に比例して費用が増える。1人用のデモのため許容
- 更新と削除は「対象が存在する」ことを条件にし、なければ404
- DynamoDBの接続・応答の待ち時間は、再試行を含めた合計をLambdaのタイムアウトより短くする。500とエラーログを出す前に打ち切られるのを防ぐため。値は詳細設計で決める
- DynamoDB Localは `-sharedDb` で起動し、保存先はボリューム。テーブル作成は再実行しても失敗しない処理にする

## 設定（環境変数）
| 変数 | ローカル | AWS |
|---|---|---|
| `TABLE_NAME` | 必須 | 必須 |
| `PORT` | 8080 | 8080 |
| `ENABLE_DEBUG_ERROR` | 検証時だけ `true` | 検証時だけ `true` |
| `AWS_ENDPOINT_URL_DYNAMODB` | DynamoDB LocalのURL | 設定しない |
| `AWS_REGION` | 任意の値 | Lambdaが設定 |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | ダミー値 | 設定しない（ロールを使用） |
| `AWS_LWA_READINESS_CHECK_PATH` | 影響なし | `/healthz` |

- `AWS_ENDPOINT_URL_DYNAMODB` はSDKが直接読む。接続先を切り替えるコードは不要（N-01）
- `TABLE_NAME` がなければ起動時に `error` ログを出して終了
- `ENABLE_DEBUG_ERROR` は `true` と完全一致のときだけ有効。未設定と他の値は無効

## ログ
標準出力に1件1行のJSON（N-05）。

| 項目 | 内容 |
|---|---|
| time, level | 時刻、`info` / `error` |
| requestId | アプリが発行するUUID。応答にも含める。リクエスト処理の外では `null` |
| method, route, status | パスは `/todos/:id` の形で記録。定義のないパスは `unmatched`。リクエスト処理の外では `null` |
| errorType | 例外の種類 |
| location | アプリのコードで最初に現れる `ファイル:行`（`error` のみ）。該当なしは `unknown` |

- タイトル、リクエスト本文は出さない（N-04）
- 例外のメッセージも出さない。利用者の入力を含む可能性があるため。スタックの先頭にもメッセージが入るので、`location` は位置の行だけから取り出す
- `location` はソースマップでTypeScriptの行に戻す
- `error` は500、起動失敗、未捕捉の例外。起動失敗と未捕捉の例外は、同じ形式で1行出して終了
- 400と404は `info` とし、Claudeへの通知対象にしない

## アプリに必要な権限
対象はToDoテーブル1つだけ。

| アクション | 使う処理 |
|---|---|
| `dynamodb:PutItem` | 登録 |
| `dynamodb:Scan` | 一覧 |
| `dynamodb:UpdateItem` | 完了切替 |
| `dynamodb:DeleteItem` | 削除 |

ログ出力の権限は3記事目で定義。

## テスト方針（N-08）
| 対象 | 方法 | 合格条件 |
|---|---|---|
| F-01〜F-08 | APIテスト（DynamoDB Localに接続） | 成功と失敗が受け入れ条件どおり |
| N-01 | ソースを検索 | 環境名による分岐が0件 |
| N-02 | アプリのコンテナを再作成 | 一覧の内容が同じ |
| N-03 | ソース、イメージ、ログを検索 | 秘密情報が0件（ローカル用のダミー値を除く） |
| N-04 | 目印の文字列を、正常な登録、不正なJSON、型違い、DynamoDB停止中の登録に入れる | ログに目印が0件 |
| N-05 | F-08と起動失敗のログをJSONとして読む | 1件1行で、必須項目がそろう |
| N-06 | 500の応答を確認 | 項目が `error` と `requestId` だけ |
| N-07 | コンテナ内で `id` を実行 | root以外 |

## 要件との対応
| 要件 | 対応箇所 |
|---|---|
| F-01〜F-08 | API |
| N-01 | 構成、設定 |
| N-02 | データをコンテナ外のDynamoDBに保存 |
| N-03 | 設定（AWSではロール、ローカルはダミー値） |
| N-04, N-05 | ログ |
| N-06 | API（エラー応答） |
| N-07 | 管理者以外のユーザーをDockerfileで指定 |
| N-08 | テスト方針 |

## 未検証
- Lambda上での動作（4記事目で確認）
- Web AdapterやLambda基盤が出すログの形式。JSON以外の行が混ざる可能性があり、5記事目の通知フィルターで考慮
- Web Adapterとコンテナの実行ユーザー指定の組み合わせ（4記事目で確認）

## レビュー記録
- 2026-12-26 `reviewer`：条件付き合格（重大0、重要5、軽微5）。10件すべて反映、再レビューは未実施

## 参照
- DynamoDBの読み取り整合性: https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html
- DynamoDB Localの起動オプション: https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.UsageNotes.html
- Lambda Web Adapter: https://github.com/awslabs/aws-lambda-web-adapter
- SDKの接続先設定: https://docs.aws.amazon.com/sdkref/latest/guide/feature-ss-endpoints.html
