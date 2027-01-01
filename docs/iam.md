# 権限表

対象：スタック `todo-app`（`01.ソースコード/infra/lib/stack.ts`）
点検：2027-01-01、`iam-check` で検出0件。自動テスト IT-11 で、この表との一致を確認する。

## ロール
| ロール | アクション | 対象リソース | 使う理由 | 使う箇所 |
|---|---|---|---|---|
| アプリ | `dynamodb:PutItem` | ToDoテーブル | 登録 | `app/src/store.ts` |
| アプリ | `dynamodb:Scan` | ToDoテーブル | 一覧 | 同上 |
| アプリ | `dynamodb:UpdateItem` | ToDoテーブル | 完了の切り替え | 同上 |
| アプリ | `dynamodb:DeleteItem` | ToDoテーブル | 削除 | 同上 |
| アプリ | `logs:CreateLogStream`, `logs:PutLogEvents` | アプリのロググループ | ログの出力 | Lambdaの実行環境 |
| 通知 | `dynamodb:GetItem`, `dynamodb:PutItem` | 通知の記録テーブル | 起動失敗の重複の判定 | `infra/notify/limit.ts` |
| 通知 | `dynamodb:UpdateItem` | 通知の記録テーブル | 60分と1日の制限（トランザクション） | 同上 |
| 通知 | `ssm:GetParameter` | `/todo-app/claude-routine` | 起動URLとトークンの取得 | `infra/notify/claude.ts` |
| 通知 | `logs:CreateLogStream`, `logs:PutLogEvents` | 通知のロググループ | ログの出力 | Lambdaの実行環境 |
| 調査用 | `cloudformation:DescribeStacks`, `DescribeStackEvents`, `DescribeStackResources`, `GetTemplate` | このスタック | 構成の確認 | ローカルのClaude Code |
| 調査用 | `lambda:GetFunctionConfiguration`, `GetFunctionConcurrency`, `GetPolicy` | 2つのLambda | 設定の確認 | 同上 |
| 調査用 | `logs:DescribeLogStreams`, `FilterLogEvents`, `GetLogEvents` | 2つのロググループ | エラーの調査 | 同上 |
| 調査用 | `cloudwatch:DescribeAlarms` | アラーム4つ | 異常の確認 | 同上 |

## 引き受けられる相手
| ロール | 相手 |
|---|---|
| アプリ、通知 | `lambda.amazonaws.com` |
| 調査用 | 本人の既存のIAMユーザーかロールのどちらか1つ（deployのパラメーターで指定） |

## 呼び出しの許可
| 呼び出す側 | 対象 | 条件 |
|---|---|---|
| `logs.amazonaws.com` | 通知Lambda | アプリのロググループ |
| `lambda.alarms.cloudwatch.amazonaws.com` | 通知Lambda | アプリのアラーム2つ、同じアカウント |
| `cloudwatch.amazonaws.com` | SNSトピック | 通知のアラーム2つ、同じアカウント |

Function URLは `AWS_IAM` 認証。公開の許可は付けない。

## 例外
| 対象 | 理由 | 人の承認 |
|---|---|---|
| ロググループのARNの末尾の `:*` | ログストリームは実行時に作られ、名前を事前に指定できない。範囲は決めたロググループの中だけ。値がCDKの参照になるため、`iam-check` では検出されない | 2027-01-01 |

根拠：[CloudWatch Logsのアクションと対象](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazoncloudwatchlogs.html)

## この表の対象外
- 本人の既存のIAMユーザーかロール、CDKの初期設定（bootstrap）が作った共用のロール。ほかの利用者と共用のため変更しない
- Claude GitHub Appの権限：`docs/design-basic-infra.md` の「Claudeの一次回答」
