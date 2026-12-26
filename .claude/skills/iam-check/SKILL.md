---
name: iam-check
description: IAM権限が必要最低限かを点検する。CDKでロールやポリシーを追加・変更したとき、deploy前、権限表を作成・更新するときに使う
---

# IAM権限の点検

点検のみ。deployとAWS上の変更はしない。

## 手順
1. `date` で開始時刻を取得し、`docs/tasks.md` に作業行と見積を追記
2. CDKのディレクトリで `npx cdk synth --quiet` を実行
3. `node .claude/skills/iam-check/scripts/check.mjs <cdk.outのパス>` を実行
   - 終了コード: 0=検出なし、1=検出あり、2=点検できず（合格扱いにしない）
4. スクリプトで判定できない項目を目視で確認（下記）
5. `docs/iam.md` の権限表と照合し、差分を報告
6. 結果を報告: 合格 / 要修正 / 例外の承認待ち
7. `docs/tasks.md` に実績と、見積との差の理由を記入

## 目視で確認
- 各アクションを使うコードが実在する。なければ削除
- CDKの `grant*` が不要なアクションを含まない。含むなら `grant(role, 'アクション名')` で個別指定
- 信頼ポリシー（誰がロールを使えるか）が必要な相手に限定されている
- `cdk bootstrap` の実行ロールが既定の AdministratorAccess のままでない。テンプレートには出ないため個別に確認

## 権限表（docs/iam.md）
| ロール | アクション | 対象リソース | 使う理由 | 使う箇所 |
|---|---|---|---|---|

## `*` の扱い
- 原則禁止
- リソース単位の指定にAWSが対応しないアクションだけ例外の候補
  - AWS公式の Service Authorization Reference で確認し、URLを記載
  - `docs/iam.md` の「例外」に理由を書き、人の承認を得る
- 検出を消すためにスクリプトを変更しない
