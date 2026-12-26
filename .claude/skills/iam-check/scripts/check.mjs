// cdk.out のテンプレートから、広すぎるIAM権限を検出する
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? 'cdk.out';
const findTemplates = (d) =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = join(d, e.name);
    if (e.isDirectory()) return e.name.startsWith('asset.') ? [] : findTemplates(p);
    return e.name.endsWith('.template.json') ? [p] : [];
  });

const files = existsSync(dir) ? findTemplates(dir) : [];
if (files.length === 0) {
  console.error(`点検できず: ${dir} にテンプレートなし。cdk synth を先に実行`);
  process.exit(2);
}

const list = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const hasStar = (v) => JSON.stringify(v).includes('*');
let count = 0;

for (const file of files) {
  const resources = JSON.parse(readFileSync(file, 'utf8')).Resources ?? {};
  for (const [id, res] of Object.entries(resources)) {
    const report = (msg) => {
      count++;
      console.log(`[検出] ${file} ${id} (${res.Type}): ${msg}`);
    };

    // ポリシー文書はリソースの種類で置き場所が違うため、Statementを再帰的に探す
    const walk = (node) => {
      if (node === null || typeof node !== 'object') return;
      if (node.Statement) list(node.Statement).forEach(checkStatement);
      Object.values(node).forEach(walk);
    };
    const checkStatement = (s) => {
      if (s.Effect !== 'Allow') return;
      for (const a of list(s.Action)) if (hasStar(a)) report(`Action ${a}`);
      for (const r of list(s.Resource)) if (hasStar(r)) report(`Resource ${JSON.stringify(r)} / Action ${list(s.Action).join(', ')}`);
      for (const k of ['NotAction', 'NotResource', 'NotPrincipal']) if (s[k]) report(`${k} の使用`);
      if (s.Principal && hasStar(s.Principal)) report('Principal *');
    };
    walk(res.Properties);

    for (const m of list(res.Properties?.ManagedPolicyArns)) {
      report(`管理ポリシー ${JSON.stringify(m)}（中身は個別に確認）`);
    }
    if (res.Type === 'AWS::Lambda::Permission' && res.Properties?.Principal === '*') report('Principal *');
    if (res.Type === 'AWS::Lambda::Url' && res.Properties?.AuthType === 'NONE') report('Function URL が認証なし');
  }
}
console.log(`テンプレート ${files.length}件、検出 ${count}件`);
process.exit(count ? 1 : 0);
