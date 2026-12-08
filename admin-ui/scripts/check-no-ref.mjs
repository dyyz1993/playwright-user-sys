#!/usr/bin/env node
// openapi.json 里不允许出现失效的 $ref（不以 #/components/ 开头的都算失效）。
// 自测（scripts/__tests__/check-no-ref.test.ts）通过环境变量 ADMIN_UI_OPENAPI_FILE 换成一份样例文件。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 环境变量优先：自测时指向样例 JSON；平时检查本包的 openapi.json
const file = process.env.ADMIN_UI_OPENAPI_FILE
  ? path.resolve(process.env.ADMIN_UI_OPENAPI_FILE)
  : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'openapi.json');
const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
const bad = [];

function walk(node, trail) {
  if (Array.isArray(node)) {
    node.forEach((item, index) => walk(item, `${trail}[${index}]`));
    return;
  }
  if (node && typeof node === 'object') {
    if (typeof node.$ref === 'string' && !node.$ref.startsWith('#/components/')) bad.push(`${trail} → ${node.$ref}`);
    for (const [key, value] of Object.entries(node)) walk(value, `${trail}.${key}`);
  }
}

walk(doc, '#');

if (bad.length > 0) {
  console.error(`openapi.json 有 ${bad.length} 处失效引用：`);
  for (const item of bad) console.error(`  ${item}`);
  process.exit(1);
}
console.log('openapi.json 没有失效引用');
