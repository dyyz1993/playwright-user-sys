#!/usr/bin/env node
// 依赖方向与禁用写法检查（规则见《01 架构与组织结构》第 5.4、5.6 节）。
// 任何一条不满足 → 打印「相对路径:行号 [规则] 说明」，退出码 1。
// 禁用写法里 R-storage、R-fetch 按语法树判断（见 AST_BANNED），其余逐行正则。
// 自测（scripts/__tests__/check-boundaries.test.ts）通过环境变量 ADMIN_UI_SRC_ROOT 把检查目标换成一个临时目录。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 环境变量优先：自测时指向临时目录；平时检查本包的 src/
const SRC_ROOT = process.env.ADMIN_UI_SRC_ROOT ? path.resolve(process.env.ADMIN_UI_SRC_ROOT) : path.join(PKG_ROOT, 'src');
const SKIP_FILES = new Set(['api/schema.d.ts']);
const FEATURE_TOP_FILES = new Set(['index.ts', 'routes.tsx', 'api.ts', 'schemas.ts', 'types.ts', 'constants.ts', 'utils.ts']);
const MAX_COMPONENT_LINES = 300;

const violations = [];
const fail = (file, line, rule, message) => violations.push(`${file}:${line} [${rule}] ${message}`);

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const toRel = (absPath) => path.relative(SRC_ROOT, absPath).split(path.sep).join('/');
const toAbs = (relPath) => path.join(SRC_ROOT, ...relPath.split('/'));

/** 测试文件：任何 __tests__/ 目录下的文件，以及 src/test/ 下的公共测试工具 */
const isTestFile = (rel) => /(^|\/)__tests__\//.test(rel) || rel.startsWith('test/');

const CODE_EXT = /\.(?:tsx?|jsx?|mjs)$/;
const SOURCE_EXTS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs'];

/**
 * 把解析出来的目标路径归一成「不带扩展名的相对路径」，之后所有白名单比较都用它：
 * - 带扩展名的去掉扩展名：`@/app/nav.ts` 和 `@/app/nav` 算同一个目标；
 * - 不带扩展名的先按 TS 的查找规则找真实文件（x.ts、x.tsx …）；找不到就当作目录引用，记成 `x/index`，
 *   这样 `@/features/users`、`@/features/users/index`、`./index.ts` 都算 `features/users/index`，
 *   而 `@/lib/utils`（真实文件是 lib/utils.ts）算 `lib/utils`。
 */
function normalizeTarget(absPath) {
  const withoutExt = absPath.replace(CODE_EXT, '');
  const isFile = SOURCE_EXTS.some((ext) => fs.existsSync(withoutExt + ext));
  return toRel(isFile ? withoutExt : `${withoutExt}${path.sep}index`);
}

/** import 路径 → 绝对路径（内部引用）；外部依赖返回 null */
function resolveImport(spec, importerAbs) {
  if (spec.startsWith('@/')) return toAbs(spec.slice(2));
  if (spec.startsWith('.')) return path.resolve(path.dirname(importerAbs), spec);
  return null;
}

/** 区域：feature:<名> | ui | shared | layout | lib | api | root | other */
function zoneOf(absPath) {
  if (!absPath) return 'external';
  const seg = toRel(absPath).split('/');
  if (seg[0] === 'features' && seg.length >= 2) return `feature:${seg[1]}`;
  if (seg[0] === 'components' && seg[1] === 'ui') return 'ui';
  if (seg[0] === 'components' && seg[1] === 'shared') return 'shared';
  if (seg[0] === 'layouts') return 'layout';
  if (seg[0] === 'lib') return 'lib';
  if (seg[0] === 'api') return 'api';
  if (seg[0] === 'app' || toRel(absPath) === 'router.tsx' || toRel(absPath) === 'main.tsx') return 'root';
  return 'other';
}

/**
 * 「自己所在的一级目录」，用来判断相对路径有没有跨出去：
 * 业务域是 features/<域>/；lib、api、layouts、components/ui、components/shared 是各自那个目录；
 * app/**、test/** 这类是它们在 src/ 下的第一层目录；src 顶层的文件（router.tsx、main.tsx）是 src/。
 */
function zoneRoot(absPath) {
  const seg = toRel(absPath).split('/');
  if (seg[0] === 'features' && seg.length >= 2) return toAbs(`features/${seg[1]}`);
  if (seg[0] === 'components' && (seg[1] === 'ui' || seg[1] === 'shared')) return toAbs(`components/${seg[1]}`);
  if (['layouts', 'lib', 'api'].includes(seg[0])) return toAbs(seg[0]);
  return seg.length === 1 ? SRC_ROOT : toAbs(seg[0]);
}

// 各区域可以引用的其它区域。同一个区域内部总是可以互相引用（见 checkImport）；业务域跨域只能引对方的 index.ts。
// ui 的白名单单独在 checkImport 里判断（只能引 lib/utils 和 components/ui/ 下），这里给空数组占位，避免 ALLOWED[base] 取到 undefined
const ALLOWED = {
  feature: ['ui', 'shared', 'lib', 'api'],
  shared: ['ui', 'lib', 'api'],
  layout: ['ui', 'shared', 'lib', 'api'],
  lib: ['lib', 'api'],
  api: ['lib', 'api'],
  ui: [],
};

const IMPORT_PATTERNS = [
  /^\s*import\s+['"]([^'"]+)['"]/,
  /\bfrom\s+['"]([^'"]+)['"]/,
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/,
  /\brequire\(\s*['"]([^'"]+)['"]\s*\)/,
];

function extractImports(text) {
  const found = [];
  text.split('\n').forEach((line, index) => {
    for (const pattern of IMPORT_PATTERNS) {
      const match = line.match(pattern);
      if (match) {
        found.push({ spec: match[1], line: index + 1 });
        break;
      }
    }
  });
  return found;
}

function checkImport(importerAbs, item) {
  const importerZone = zoneOf(importerAbs);
  const base = importerZone.startsWith('feature:') ? 'feature' : importerZone;
  const importerRel = toRel(importerAbs);
  const targetAbs = resolveImport(item.spec, importerAbs);
  if (!targetAbs) return; // 外部依赖

  // ① 相对路径不能跨出自己所在的一级目录。对所有文件生效（含 app/**、router.tsx、main.tsx、test/**）
  if (item.spec.startsWith('.')) {
    const root = zoneRoot(importerAbs);
    const inside = targetAbs === root || targetAbs.startsWith(`${root}${path.sep}`);
    if (!inside) fail(importerRel, item.line, 'R-相对路径', '相对路径不能跨出自己所在的一级目录，跨目录请使用 @/ 别名');
  }

  // ② 依赖方向只约束下面列出的区域；app/**、router.tsx、main.tsx、test/** 不受限制
  if (base === 'root' || base === 'other') return;

  const targetZone = zoneOf(targetAbs);
  const targetRel = normalizeTarget(targetAbs);

  let ok = ALLOWED[base].includes(targetZone);
  // 同一个区域内部随便引：layouts 引 layouts（AppShell 引 ./AppSidebar）、components/shared 引 components/shared
  // （DataTable 引 ./ErrorState）、lib 引 lib、api 引 api、业务域引自己域内的文件
  if (targetZone === importerZone) ok = true;
  // 跨域只能引对方的 index.ts（@/features/<域>），归一后是 features/<域>/index
  if (!ok && base === 'feature' && targetZone.startsWith('feature:')) {
    ok = /^features\/[^/]+\/index$/.test(targetRel);
  }
  // ui 只能引 lib/utils 和 components/ui/ 下的任何文件（shadcn 的组件之间本来就互相引用：dialog 引 button、form 引 label）
  if (base === 'ui') ok = targetRel === 'lib/utils' || targetRel.startsWith('components/ui/');
  // 外壳的导航数据放在 app/nav.ts（纯数据），这是 layouts 引用 app/** 的唯一例外
  if (base === 'layout' && targetRel === 'app/nav') ok = true;
  // 测试文件可以用公共测试工具 src/test/*（renderWithApp 等）
  if (!ok && isTestFile(importerRel) && targetZone === 'other' && targetRel.startsWith('test/')) ok = true;

  if (!ok) fail(importerRel, item.line, 'R-依赖方向', `不能从「${base}」引用「${targetRel}」（规则见 01 第 5.4 节）`);
}

const isFeatureApi = (rel) => /^features\/[^/]+\/api\.ts$/.test(rel);
// features/<域>/types.ts 里可以写 paths['/api/…'] 这种类型索引（01 第 8.1 节、A0 第 0.2 节的示例）；运行时调用不在这里
const isFeatureTypes = (rel) => /^features\/[^/]+\/types\.ts$/.test(rel);

// 文件级的禁用写法，逐行正则。allowed(rel) 返回 true 就放行，只有两种：
//   1. 这条规则的唯一合法出处（例如 XMLHttpRequest 只在 api/upload.ts）；
//   2. 测试文件（__tests__/ 下、src/test/ 下）里的 R-location、R-XHR、R-查看器地址、R-原生弹窗、
//      R-/api/字面量、R-client调用、R-写死前缀——它们在测试里是被测对象或断言内容。
// 不放行测试的规则没有 allowed：R-HTML、R-eval、R-document.write、R-innerHTML、R-eslint-disable、R-ts-ignore、
// R-as-unknown、R-emoji。
// R-storage、R-fetch 不在这里：这两条按语法树判断，见下面的 AST_BANNED。
const BANNED = [
  { rule: 'R-HTML', re: /dangerouslySetInnerHTML/, message: '禁止把字符串当 HTML 渲染；展示代码或 JSON 用 <pre><code>' },
  { rule: 'R-eval', re: /\beval\s*\(|\bnew\s+Function\s*\(/, message: '禁止 eval / new Function' },
  { rule: 'R-document.write', re: /\bdocument\.write\s*\(/, message: '禁止 document.write' },
  { rule: 'R-innerHTML', re: /\.\s*(innerHTML|outerHTML)\s*=[^=]|\binsertAdjacentHTML\s*\(/, message: '禁止直接写 innerHTML' },
  { rule: 'R-eslint-disable', re: /eslint-disable/, message: '禁止 eslint-disable，把问题修掉' },
  { rule: 'R-ts-ignore', re: /@ts-ignore|@ts-expect-error|@ts-nocheck/, message: '禁止 @ts-ignore / @ts-expect-error / @ts-nocheck' },
  { rule: 'R-as-unknown', re: /\bas\s+unknown\s+as\b/, message: '禁止 as unknown as …，请把类型收窄写对' },
  { rule: 'R-emoji', re: /[\u{1F300}-\u{1FAFF}\u{FE0F}\u{2705}\u{274C}]/u, message: '不要用 emoji，图标用 lucide-react' },
  {
    rule: 'R-原生弹窗',
    re: /\b(window\.|globalThis\.)?(alert|confirm|prompt)\s*\(/,
    message: '禁止原生 alert / confirm / prompt，用 Toast 或对话框',
    allowed: isTestFile,
  },
  {
    rule: 'R-location',
    re: /\bwindow\.location\b|\blocation\.(href\s*=[^=]|assign\s*\(|replace\s*\(|reload\s*\()/,
    message: '页面跳转请用 useNavigate；整页刷新用 @/lib/reload 的 reloadPage()；取当前站点地址用 @/lib/utils 的 absoluteUrl()',
    allowed: (rel) => rel === 'lib/reload.ts' || rel === 'lib/utils.ts' || isTestFile(rel),
  },
  {
    rule: 'R-XHR',
    re: /\bXMLHttpRequest\b/,
    message: 'XMLHttpRequest 只允许出现在 src/api/upload.ts（带进度的上传）；其它请求一律用 client',
    allowed: (rel) => rel === 'api/upload.ts' || isTestFile(rel),
  },
  {
    rule: 'R-/api/字面量',
    re: /['"`]\/api\//,
    message:
      '"/api/…" 只能出现在 features/<域>/api.ts、features/<域>/types.ts（类型索引）、src/api/ 下（client.ts、queries.ts、upload.ts、search.ts）或测试文件（__tests__/、src/test/）里',
    allowed: (rel) => isFeatureApi(rel) || isFeatureTypes(rel) || rel.startsWith('api/') || isTestFile(rel),
  },
  {
    rule: 'R-client调用',
    re: /\bclient\.(GET|POST|PUT|DELETE|PATCH|OPTIONS|HEAD)\b/,
    message: '接口调用只能写在 features/<域>/api.ts、src/api/ 下，或测试文件里',
    allowed: (rel) => isFeatureApi(rel) || rel.startsWith('api/') || isTestFile(rel),
  },
  {
    rule: 'R-写死前缀',
    re: /['"`]\/(console|admin)(\/|['"`?])/,
    message: '不允许写死路由前缀；应用内跳转用 useNavigate',
    allowed: isTestFile,
  },
  {
    rule: 'R-查看器地址',
    re: /['"`]\/(chrome-viewer|browser-viewer)\//,
    message: '查看器地址请用 @/lib/viewer 的 viewerUrl() / openViewer()',
    allowed: (rel) => rel === 'lib/viewer.ts' || isTestFile(rel),
  },
];

function checkBanned(rel, text) {
  text.split('\n').forEach((line, index) => {
    for (const item of BANNED) {
      if (item.re.test(line) && !(item.allowed && item.allowed(rel))) {
        fail(rel, index + 1, item.rule, item.message);
      }
    }
  });
}

// --------------------------------------------------------------------------------------
// 按语法树判断的两条规则。逐行正则分不清「代码里的引用」和「文字里的同名词」，字符串、注释里的
// localStorage、fetch( 也会被拦，源码里于是出现了 ['local', 'Storage'].join('') 这种为了过检查把词拆开的写法。
// 这两条改成用 TypeScript 编译器（本包的 devDependency）把文件解析成语法树再看：
// - R-storage：localStorage / sessionStorage 被当成一个值来引用才算——localStorage.getItem(…)、
//   const s = localStorage、window.localStorage、x.localStorage、简写属性 { localStorage }。字符串、模板字符串、
//   注释、对象字面量的键（{ localStorage: 1 }）、声明名、['localStorage']、类型里的都不算。
// - R-fetch：fetch 是调用的被调用者才算——fetch(…)、window.fetch(…)、globalThis.fetch(…)、x.fetch(…)。
//   字符串、模板字符串、注释、对象字面量的键、x['fetch'](…) 里的都不算。
// 对象上有同名的数据字段时写 x['localStorage']，不写 x.localStorage。
// 代价：每次运行要加载 typescript、把全部文件解析一遍，比逐行正则慢一秒上下；自测里能合批的样例写进同一个目录、只起一个子进程。
// --------------------------------------------------------------------------------------
/** .ts 按 TS 解析、.tsx 按 TSX 解析：按错的种类解析，泛型箭头函数或 JSX 会被当成语法错误 */
const SCRIPT_KINDS = { '.ts': ts.ScriptKind.TS, '.tsx': ts.ScriptKind.TSX };
const STORAGE_NAMES = new Set(['localStorage', 'sessionStorage']);

/** 被调用者最外层的名字：fetch(…) → 'fetch'；window.fetch(…)、x.fetch(…) → 'fetch'；x['fetch'](…)、(fetch)(…) → null */
function calleeName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return null;
}

/**
 * 叫 localStorage / sessionStorage 的标识符是不是在取一个值。window.localStorage 和简写属性 { localStorage } 是；
 * 声明名（function f(localStorage)）、对象字面量的键（{ localStorage: 1 }）、改名的来源（{ localStorage: ls } = obj）不是。
 */
function isStorageReference(identifier) {
  const parent = identifier.parent;
  if (!parent) return true;
  if (ts.isPropertyAccessExpression(parent) || ts.isShorthandPropertyAssignment(parent)) return true;
  return parent.name !== identifier && parent.propertyName !== identifier;
}

// 按语法树判断的规则。allowed(rel) 的含义同 BANNED；match(node) 返回 true 表示这个节点违规
const AST_BANNED = [
  {
    rule: 'R-storage',
    match: (node) => ts.isIdentifier(node) && STORAGE_NAMES.has(node.text) && isStorageReference(node),
    message: '请用 @/lib/storage 的 loadSetting / saveSetting',
    allowed: (rel) => rel === 'lib/storage.ts' || isTestFile(rel),
  },
  {
    rule: 'R-fetch',
    match: (node) => ts.isCallExpression(node) && calleeName(node.expression) === 'fetch',
    message: '原生 fetch 只允许出现在 features/playground/api.ts（端点在运行时才确定）；其它请求一律用 client',
    allowed: (rel) => rel === 'features/playground/api.ts' || isTestFile(rel),
  },
];

function checkAstBanned(file, rel, text) {
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, SCRIPT_KINDS[path.extname(file)]);
  // 文件不是合法的 TypeScript：语法树不可信，记一条让检查变红（退出码 1），不在它上面继续找
  if (sourceFile.parseDiagnostics.length > 0) {
    for (const diagnostic of sourceFile.parseDiagnostics) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(diagnostic.start);
      const detail = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ');
      fail(rel, line + 1, 'R-解析失败', `不是合法的 TypeScript，没法按语法树检查 R-storage / R-fetch：${detail}`);
    }
    return;
  }

  const rules = AST_BANNED.filter((item) => !(item.allowed && item.allowed(rel)));
  if (rules.length === 0) return;

  // 每条规则每行只报一次，和逐行正则时的输出一致
  const reported = new Set();
  const visit = (node) => {
    // 类型里的引用（type T = typeof localStorage）不涉及运行时，不看；class … extends X 里的 X 是表达式，要看
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    for (const item of rules) {
      if (item.match(node)) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        const key = `${item.rule}:${line}`;
        if (!reported.has(key)) {
          reported.add(key);
          fail(rel, line + 1, item.rule, item.message);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

function checkFeatureLayout(rel) {
  if (!rel.startsWith('features/')) return;
  const seg = rel.split('/');
  const topLevel = seg.length === 3;
  const inSub = seg.length > 3 && (seg[2] === 'components' || seg[2] === '__tests__');
  if (!topLevel && !inSub) {
    fail(rel, 1, 'R-feature-结构', '业务域里只能放固定文件（见 01 第 5.3 节）以及 components/ 与 __tests__/ 子目录');
    return;
  }
  if (topLevel && !FEATURE_TOP_FILES.has(seg[2])) {
    fail(rel, 1, 'R-feature-文件名', `「${seg[2]}」不在允许的文件名里：${[...FEATURE_TOP_FILES].join(' / ')}`);
  }
}

function countCodeLines(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('//') && !line.startsWith('/*') && !line.startsWith('*')).length;
}

function checkComponentSize(absPath, rel, text) {
  const isComponent = /^(features\/[^/]+\/components|components\/shared|layouts)\/.*\.tsx$/.test(rel) && !rel.includes('__tests__');
  if (isComponent && countCodeLines(text) > MAX_COMPONENT_LINES) {
    fail(rel, 1, 'R-文件行数', `组件文件超过 ${MAX_COMPONENT_LINES} 行，请拆分`);
  }
}

if (!fs.existsSync(SRC_ROOT)) {
  console.error(`找不到目录：${SRC_ROOT}`);
  process.exit(2);
}

const files = walk(SRC_ROOT).filter((file) => /\.(ts|tsx)$/.test(file) && !SKIP_FILES.has(toRel(file)));

for (const file of files) {
  const rel = toRel(file);
  const text = fs.readFileSync(file, 'utf8');
  for (const item of extractImports(text)) checkImport(file, item);
  checkBanned(rel, text);
  checkAstBanned(file, rel, text);
  checkFeatureLayout(rel);
  checkComponentSize(file, rel, text);
}

if (violations.length > 0) {
  console.error(`边界检查发现 ${violations.length} 处问题：`);
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}
console.log(`边界检查通过（${files.length} 个文件）`);
