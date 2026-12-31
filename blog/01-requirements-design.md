<!-- タイトル欄に入力：Claude Codeで要件定義から運用保守までやってみる（1）アプリの要件定義と設計 -->

## はじめに

こんにちは、クラウド事業部の松岡です。

Claude Codeはコードを書く道具として使われることが多いですが、要件定義や運用保守にも使えるのでしょうか。この連載では、簡単なToDoアプリを題材に、要件定義から運用保守までをClaude Codeで進めます。

取り組みたい課題は2つあります。1つは、見積とタスク管理が苦手なこと。もう1つは、エラーをClaudeに送って一次回答させる仕組みを初めて作ることです。

全5回の1回目では、アプリの要件定義と設計を扱います。作業手順をClaude Codeの「スキル」として用意し、人が承認するまで次の工程に進ませないようにします。

| 回 | 内容 |
|---|---|
| 1（今回） | アプリの要件定義、設計 |
| 2 | 実装、Dockerでの動作確認 |
| 3 | インフラの要件定義、設計、権限、コスト上限 |
| 4 | AWS CDKでAWSに移行 |
| 5 | 運用、エラー通知とClaudeによる一次回答 |

## この記事で作るもの

* 要件定義と設計の手順を書いたスキル
* 設計書をレビューするサブエージェント
* ToDoアプリの要件定義書、基本設計書、詳細設計書
* 見積と実績の記録表

## 対象読者

* Claude Codeを使ったことがあり、コーディング以外にも活用したい方
* AIに任せる範囲と、人が確認する範囲の分け方を知りたい方
* AWS LambdaとDynamoDBの基本を知っている方

## 前提条件

* Claude Codeを利用できること（執筆時のバージョンは2.1.358）
* OSはWindows 11を使用
* コマンド例はBash形式です。WindowsではGit Bashなどで実行してください。

今回は文書の作成だけを行います。AWSのリソースは作成しないため、AWSの料金は発生しません。

## ソースコード

本記事で使用するスキル、サブエージェント、設計書は[GitHubリポジトリ](https://github.com/tmatusoka-apc/blog-with-claude)で公開しています。記事中では主な部分だけを抜粋します。

| 種類 | ファイル |
|---|---|
| 要件定義のスキル | [requirements/SKILL.md](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/.claude/skills/requirements/SKILL.md) |
| 設計のスキル | [design/SKILL.md](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/.claude/skills/design/SKILL.md) |
| レビュー用のサブエージェント | [reviewer.md](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/.claude/agents/reviewer.md) |
| 要件定義書 | [requirements-app.md](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/docs/requirements-app.md) |
| 基本設計書 | [design-basic-app.md](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/docs/design-basic-app.md) |
| 詳細設計書 | [design-detail-app.md](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/docs/design-detail-app.md) |

## 構成

### 作業の流れ

![作業の流れ：要件定義、基本設計、詳細設計のそれぞれで人が承認し、実装に進む](images/01-flow.png)

文書の作成とレビューはClaude、承認は人が担当します。

### アプリの構成

![アプリの構成：ローカルはDocker上のToDoアプリとDynamoDB Local、AWSはFunction URL、Lambda、DynamoDB](images/01-app.png)

まずDockerで動かし、その後ソースを変えずにLambdaへ移行する方針です。

## 手順

### 1. フォルダーを用意

プロジェクトのフォルダーで、次のコマンドを実行します。

```bash
mkdir -p .claude/skills/requirements .claude/skills/design .claude/agents docs
```

### 2. 要件定義のスキルを作成

スキルは、Claude Codeに渡す作業手順書です。`.claude/skills/<名前>/SKILL.md`に置くと、必要な場面でClaudeが読み込みます。

[`.claude/skills/requirements/SKILL.md`](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/.claude/skills/requirements/SKILL.md)の主な部分は次のとおりです。

```markdown
---
name: requirements
description: 要件定義書を作成・更新する。アプリまたはインフラの要件定義を始めるとき、要件の追加・変更があったときに使う。設計・実装には使わない
argument-hint: "[app|infra]"
---

（中略）

3. 要件定義書を作成。未確定の項目は仮の案を置き「未確定」に列挙
4. 未確定のうち、答えで設計が変わるものだけをユーザーに質問（最大4問、推奨案つき）
5. 回答を反映し、自己チェックを実施
6. ユーザーに承認を依頼。承認の発言があるまで状態は「承認待ち」、設計に進まない
```

ポイントは2つです。

* 質問を絞る：答えによって設計が変わることだけを質問させます。
* 止まる場所を決める：文書に「承認待ち」「承認済み」の状態を持たせます。

[設計のスキル](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/.claude/skills/design/SKILL.md)も同じ形で作り、「上位の文書が承認済みでなければ中止する」という条件を加えました。

### 3. レビュー用のサブエージェントを作成

サブエージェントは、元の会話とは別に動くClaudeです。設計時の会話を引き継がないため、渡した文書と依頼内容をもとに判定します。

[`.claude/agents/reviewer.md`](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/.claude/agents/reviewer.md)の設定部分の抜粋です。

```markdown
---
name: reviewer
description: 設計書・コード・CDKのレビュー担当。成果物は修正せず、判定と指摘だけを返す。対象ファイルと上位文書のパスを渡して使う
tools: Read, Glob, Grep
---
```

使える道具を読み取りと検索だけにし、レビュー担当が文書を書き換えられないようにしています。

### 4. 要件定義書を作成

Claude Codeで要件定義を依頼します。スキル名を直接指定する場合は、次のように入力します。

```text
/requirements app
```

機能は、登録、一覧、完了の切り替え、削除を中心に最小限としました。各要件には、合否を判定できる条件をつけています。

| ID | 要件 | 受け入れ条件 |
|---|---|---|
| F-02 | 入力チェック | 空、空白のみ、101文字以上のタイトルは登録されず、400を返す |
| F-05 | 削除 | 削除したToDoが一覧に出ない |

Claudeからの質問は3つでした。

| 質問 | 決定 |
|---|---|
| 画面をつけるか | つけない（APIのみ） |
| 開発言語は何か | TypeScript |
| エラーログをClaudeに送ってよいか | よい |

画面をつけない理由は、認証方式にあります。AWSではLambdaのURLをIAM認証で保護する予定です。この方式ではリクエストに署名が必要で、ブラウザでURLを直接開いても使えません。

また、エラーログは5回目でClaudeに送ります。そのため、ToDoのタイトルやリクエスト本文をログに出さないことも要件に入れました。

### 5. 基本設計書を作成

要件を承認した後、基本設計を依頼します。

```text
/design basic app
```

主な決定は次のとおりです。

* Lambda Web Adapterを使用：Lambdaへの呼び出しをHTTPに変換する部品です。アプリは普通のHTTPサーバーとして作れます。
* 接続先は環境変数で切り替え：AWS SDKは`AWS_ENDPOINT_URL_DYNAMODB`を直接読み取ります。ローカルとAWSを切り替えるコードは不要です。
* 権限は4つだけ：対象はToDoのテーブル1つに限定します。

| アクション | 使う処理 |
|---|---|
| `dynamodb:PutItem` | 登録 |
| `dynamodb:Scan` | 一覧 |
| `dynamodb:UpdateItem` | 完了の切り替え |
| `dynamodb:DeleteItem` | 削除 |

### 6. 設計書をレビュー

作成した設計書を、サブエージェントにレビューさせます。

```text
docs/design-basic-app.md を reviewer にレビューさせて
```

基本設計を承認した後、詳細設計も同じ流れで進めました。結果は2回とも「条件付き合格」です。

| 対象 | 重大 | 重要 | 軽微 |
|---|---|---|---|
| 基本設計 | 0 | 5 | 5 |
| 詳細設計 | 0 | 4 | 9 |

23件すべてを[基本設計書](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/docs/design-basic-app.md)と[詳細設計書](https://github.com/tmatusoka-apc/blog-with-claude/blob/main/docs/design-detail-app.md)に反映しました。代表的な指摘は2つです。

#### 登録直後の一覧に、古い内容が出る可能性

DynamoDBの読み取りは、既定では直前の書き込みが反映されない場合があります。ローカル版ではほとんど起きないため、テストでは気づきにくい問題です。一覧の取得に`ConsistentRead: true`を指定しました。読み取り費用は既定の2倍です。

#### 成功した登録が、失敗として返る可能性

登録には「同じIDがなければ」という条件をつけていました。成功後に応答だけが失われると、SDKの再試行がこの条件に当たり、エラーになります。条件を外し、同じ内容を何度送っても結果が変わらないようにしました。

### 7. 見積と実績を記録

作業の前に見積を書き、後から実績と比べます。次は、Claudeの作業のうち計測できた設計の分です。

| 作業 | 見積 | 実績 |
|---|---|---|
| 設計スキル、レビュー担当、基本設計の下書き | 3分 | 1分 |
| 詳細設計の下書き | 4分 | 3分 |
| 詳細設計のレビューと反映 | 3分 | 4分 |

実績は分単位の切り上げで、人が確認や承認にかけた時間は含みません。最初のスキル作成、要件定義、基本設計のレビューは、見積を記録していませんでした。

## 動作確認

次の4点を確認します。

1. `docs`に要件定義書、基本設計書、詳細設計書がある
2. 3つの文書の状態が「承認済み」になっている
3. すべての要件IDについて、設計書に対応する記載がある
4. レビューの指摘と対応が、設計書に記録されている

状態は次のコマンドで確認できます。

```bash
grep -n '^状態' docs/*.md
```

## おわりに

手順をスキルに書くことで、Claudeが質問する内容と、人の承認を待つ場所を決められました。作成とレビューの担当を分けたことで、設計の抜けも見つかりました。

【要記入：進めてみた感想。承認の判断で迷った点、確認にかかった時間など】

Docker上とLambda上での動作は、まだ確認していません。次回は、この設計をもとにアプリを実装し、Dockerで動かします。

## 参考リンク

* [Claude Code：スキル](https://code.claude.com/docs/ja/skills)
* [Claude Code：サブエージェント](https://code.claude.com/docs/ja/sub-agents)
* [AWS Lambda Web Adapter](https://github.com/aws/aws-lambda-web-adapter)
* [DynamoDBの読み取り整合性](https://docs.aws.amazon.com/ja_jp/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html)
* [AWS SDKのサービス別エンドポイント](https://docs.aws.amazon.com/ja_jp/sdkref/latest/guide/feature-ss-endpoints.html)
