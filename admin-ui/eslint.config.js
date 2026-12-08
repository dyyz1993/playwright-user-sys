import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'coverage', 'node_modules', 'playwright-report', 'test-results', 'src/api/schema.d.ts'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { ecmaVersion: 2022, globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      // 默认是 warn；这里改成 error，依赖数组写错必须在提交前修掉
      'react-hooks/exhaustive-deps': 'error',
      'react-refresh/only-export-components': ['error', { allowConstantExport: true }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports', fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
      'no-restricted-globals': ['error', 'alert', 'confirm', 'prompt'],
      'no-restricted-properties': [
        'error',
        { object: 'window', property: 'localStorage', message: '请用 @/lib/storage 的 loadSetting / saveSetting' },
        { object: 'window', property: 'sessionStorage', message: '请用 @/lib/storage 的 loadSetting / saveSetting' },
        { object: 'document', property: 'cookie', message: '前端不读写 Cookie' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: 'JSXAttribute[name.name="dangerouslySetInnerHTML"]', message: '禁止把字符串当 HTML 渲染' },
        { selector: 'CallExpression[callee.name="eval"], NewExpression[callee.name="Function"]', message: '禁止 eval / new Function' },
        { selector: 'AssignmentExpression[left.object.name="window"][left.property.name="location"]', message: '页面跳转请用 useNavigate' },
        { selector: 'TSAsExpression[expression.type.name="unknown"]', message: '禁止 as unknown as …，请把类型收窄写对' },
      ],
    },
  },
  {
    // shadcn 生成的组件：一个文件同时导出组件与 variants 是官方写法
    files: ['src/components/ui/**'],
    rules: { 'react-refresh/only-export-components': 'off', '@typescript-eslint/consistent-type-imports': 'off' },
  },
  {
    // localStorage 的唯一入口（边界检查脚本的 R-storage 也只放行这一个文件）
    files: ['src/lib/storage.ts'],
    rules: { 'no-restricted-properties': 'off' },
  },
  {
    // TanStack Table 官方的类型增强写法：类型参数必须与被合并的接口同名（改名会破坏声明合并），这里必须是未使用的
    files: ['src/lib/table-meta.ts'],
    rules: { '@typescript-eslint/no-unused-vars': 'off' },
  },
  {
    // 检查脚本是 .mjs、不参与类型检查，运行时全局来自 Node（对 .ts 不生效，浏览器代码不放开 Node 全局）
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
);
