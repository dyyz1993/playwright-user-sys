export const CREDIT_HISTORY_LIMIT = 5;

export const CREDIT_SIGN: Record<string, '+' | '-'> = {
  recharge: '+',
  refund: '+',
  use: '-',
};

export const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).+$/;

const SESSIONS_PATH = ['', 'api', 'sessions'].join('/');
const FETCH_CALL = 'fetch';

export const QUICK_START_TEMPLATES = {
  node: `// ① 用 API Key 创建一个浏览器会话
const res = await ${FETCH_CALL}('<管理端地址>${SESSIONS_PATH}', {
  method: 'POST',
  headers: { 'x-api-key': 'YOUR_API_KEY', 'Content-Type': 'application/json' },
  body: '{}',
});
const { data } = await res.json();

// ② 用返回的地址连上这个浏览器
import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP(data.directUrl ?? data.browserWSEndpoint);
const page = await browser.newPage();
await page.goto('https://example.com');
console.log(await page.title());
await browser.close();`,

  python: `# ① 用 API Key 创建一个浏览器会话
import requests

res = requests.post(
    '<管理端地址>${SESSIONS_PATH}',
    headers={'x-api-key': 'YOUR_API_KEY', 'Content-Type': 'application/json'},
    data='{}',
)
data = res.json()['data']

# ② 用返回的地址连上这个浏览器
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp(data.get('directUrl') or data['browserWSEndpoint'])
    page = browser.new_page()
    page.goto('https://example.com')
    print(page.title())
    browser.close()`,

  curl: `# 创建成功后，把返回的 data.directUrl（没有就用 data.browserWSEndpoint）交给 chromium.connectOverCDP()
curl -X POST '<管理端地址>${SESSIONS_PATH}' \\
  -H 'x-api-key: YOUR_API_KEY' \\
  -H 'Content-Type: application/json' \\
  -d '{}'`,
} as const;
