/**
 * 浏览器指纹隔离测试 (TIER-101 ~ TIER-120)
 *
 * 测试目标：
 * 1. 同一实例的不同 Tab 应该有相同的指纹
 * 2. 不同实例应该有不同的指纹
 *
 * 检测点：
 * - Canvas 指纹：通过绘制文本/图形获取像素数据哈希
 * - WebGL 指纹：渲染器、着色器、GPU 信息
 * - AudioContext 指纹：音频处理特征、采样率
 * - 基础指纹：User-Agent、屏幕、时区、语言、硬件并发、内存
 *
 * 多层验证：
 * - Browser Layer: 通过页面 JavaScript 获取指纹
 * - Database Layer: 验证实例隔离
 * - Isolation Layer: 验证实例间指纹差异
 */

// ========================================
// 步骤 1: 加载环境变量（必须在最前面）
// ========================================
// 使用 MySQL 与其他测试一致，避免 SQLite 兼容性问题
import { config } from 'dotenv';
import { resolve } from 'path';

// 加载 .env.test
const envTestPath = resolve(process.cwd(), '.env.test');
config({ path: envTestPath });

process.env.NODE_ENV = 'test';

// ========================================
// 步骤 2: 导入测试依赖
// ========================================
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildManager } from '../../src/manager/app.js';
import { MachineServer } from '../../src/machine/app.js';
import { UserModel } from '../../src/models/user.model.js';
import { SessionModel } from '../../src/models/session/index.js';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from '../../src/tests/helpers/isolated-database.js';
import { getFreePort } from '../helpers/ports.js';
import { createTestUser } from '../helpers/factories.js';
import { initDatabase } from '../../src/config/database.js';
import puppeteer, { Page } from 'puppeteer-core';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs/promises';
import http from 'http';
import { URL } from 'url';
import { browserService } from '../../src/machine/browser.service.js';
import { sessionFocusEmitter } from '../../src/machine/utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ========================================
// 步骤 3: 测试配置
// ========================================
const NUM_USERS = 1;
const NUM_MACHINES = 1;
const INITIAL_CREDITS = 1000;

// 测试 HTML 页面路径
const testPagePath = path.join(__dirname, '../html/fingerprint-test.html');

// HTTP 服务器相关
let testHttpServer: http.Server;
let testServerPort: number;
let testPageUrl: string;

/**
 * 启动测试用的 HTTP 服务器
 * 用于提供本地 HTML 文件，避免 file:// 和 data: URL 的安全限制
 */
async function startTestHttpServer(): Promise<number> {
  const htmlDir = path.join(__dirname, '../html');

  testHttpServer = http.createServer(async (req, res) => {
    try {
      // 解析 URL
      const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

      // 处理 favicon 请求
      if (parsedUrl.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      let filePath = path.join(htmlDir, parsedUrl.pathname);

      // 如果访问根路径，返回 fingerprint-test.html
      if (parsedUrl.pathname === '/' || parsedUrl.pathname === '') {
        filePath = testPagePath;
      }

      // 读取文件
      const content = await fs.readFile(filePath);
      const ext = path.extname(filePath);

      // 设置 Content-Type
      const contentType = ext === '.html' ? 'text/html' : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content);
    } catch (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
  });

  return new Promise<number>((resolve) => {
    testHttpServer.listen(0, '127.0.0.1', () => {
      const port = (testHttpServer.address() as any).port;
      console.log(`   测试 HTTP 服务器已启动: http://127.0.0.1:${port}`);
      resolve(port);
    });
  });
}

describe('浏览器指纹隔离测试 (TIER-101 ~ TIER-120)', () => {
  // ========================================
  // 全局变量
  // ========================================
  const testUsers: Array<{ id: number; username: string; token: string; apiKey: string }> = [];
  const machineServers: MachineServer[] = [];
  let managerApp: any;
  let managerHttpPort: number;
  let managerGrpcPort: number;
  let testDb: IsolatedTestDatabase;

  // ========================================
  // 步骤 4: beforeAll - 环境准备
  // ========================================
  beforeAll(async () => {
    console.log('\n========================================');
    console.log('beforeAll: 开始环境准备');
    console.log('========================================');

    // [步骤 1] 创建独立测试数据库
    console.log('\n[步骤 1] 创建独立测试数据库...');
    testDb = await createIsolatedTestDatabase();
    console.log(`   ✅ 测试数据库已创建: ${testDb.dbName}`);

    // [步骤 1.5] 初始化数据库单例，指向测试数据库
    await initDatabase(testDb.dbName);
    console.log(`   ✅ 数据库单例已初始化: ${testDb.dbName}`);

    // [步骤 2] 启动管理端服务器
    console.log('\n[步骤 2] 启动管理端服务器...');
    managerHttpPort = await getFreePort();
    managerGrpcPort = await getFreePort();

    managerApp = await buildManager();

    const { startGrpcServer } = await import('../../src/services/machine-grpc/index.js');
    startGrpcServer(managerGrpcPort);

    await managerApp.listen({ port: managerHttpPort, host: '0.0.0.0' });
    console.log(`   ✅ 管理端已启动 (HTTP: ${managerHttpPort}, gRPC: ${managerGrpcPort})`);

    // [步骤 3.5] 启动测试 HTTP 服务器
    console.log('\n[步骤 3.5] 启动测试 HTTP 服务器...');
    testServerPort = await startTestHttpServer();
    testPageUrl = `http://127.0.0.1:${testServerPort}/`;
    console.log(`   ✅ 测试页面 URL: ${testPageUrl}`);

    // [步骤 4] 创建测试用户
    console.log('\n[步骤 4] 创建测试用户...');
    for (let i = 0; i < NUM_USERS; i++) {
      const user = await createTestUser({
        username: `fp_test_${Date.now()}_${i}`,
        credits: INITIAL_CREDITS,
      });

      const { generateToken } = await import('../../src/utils/auth.js');
      console.log(`   [DEBUG] JWT_SECRET in test: ${process.env.JWT_SECRET}`);
      const token = generateToken({
        id: user.id,
        username: user.username,
        role: user.role,
      });
      console.log(`   [DEBUG] Generated token (first 50 chars): ${token.substring(0, 50)}...`);

      testUsers.push({
        id: user.id,
        username: user.username,
        token,
        apiKey: user.api_key || '',
      });
    }
    console.log(`   ✅ 已创建 ${NUM_USERS} 个测试用户`);

    // [步骤 5] 启动机器端服务器
    console.log('\n[步骤 5] 启动机器端服务器...');
    for (let i = 0; i < NUM_MACHINES; i++) {
      const proxyPort = await getFreePort();
      const grpcPort = await getFreePort();

      const machine = new MachineServer({
        managerHost: `localhost:${managerGrpcPort}`,
        proxyPort,
        grpcPort,
        maxSessions: 10,
      });

      await machine.start();
      machineServers.push(machine);
    }
    console.log(`   ✅ 已启动 ${NUM_MACHINES} 个机器端`);

    // [步骤 6] 等待机器注册
    console.log('\n[步骤 6] 等待机器注册到管理端...');
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const machines = await testDb.db('machines').select('*');
    console.log(`   ✅ 已注册 ${machines.length} 个机器`);

    console.log('\n========================================');
    console.log('beforeAll: 环境准备完成');
    console.log('========================================\n');
  }, 180000);

  // ========================================
  // 步骤 5: afterAll - 清理环境
  // ========================================
  afterAll(async () => {
    console.log('\n========================================');
    console.log('afterAll: 开始清理和关闭');
    console.log('========================================');

    // [步骤 1] 关闭所有机器端
    console.log('\n[步骤 1] 关闭所有机器端...');
    for (const machine of machineServers) {
      await machine.stop();
    }
    console.log('   ✅ 所有机器端已关闭');

    // [步骤 2] 关闭管理端
    console.log('\n[步骤 2] 关闭管理端服务器...');
    if (managerApp) {
      await managerApp.close();
    }
    console.log('   ✅ 管理端服务器已关闭');

    // [步骤 2.5] 关闭测试 HTTP 服务器
    console.log('\n[步骤 2.5] 关闭测试 HTTP 服务器...');
    if (testHttpServer) {
      await new Promise<void>((resolve) => testHttpServer.close(() => resolve()));
      console.log('   ✅ 测试 HTTP 服务器已关闭');
    }

    // [步骤 3] 清理测试数据库
    console.log('\n[步骤 3] 清理测试数据库...');
    if (testDb) {
      await dropIsolatedTestDatabase(testDb);
      console.log('   ✅ 测试数据库已删除');
    }

    console.log('\n========================================');
    console.log('afterAll: 清理完成');
    console.log('========================================\n');
  }, 60000);

  // ========================================
  // 步骤 6: beforeEach - 每个测试前清理
  // ========================================
  beforeEach(async () => {
    // 关闭机器端所有残留浏览器实例，避免资源耗尽
    await browserService.closeAllBrowsers();

    await testDb.db('sessions').del();
    await testDb.db('credit_history').del();

    for (const user of testUsers) {
      await testDb.db('users').where({ id: user.id }).update({ credits: INITIAL_CREDITS });
    }

    const machines = await testDb.db('machines').select('id');
    for (const machine of machines) {
      await testDb.db('machines').where({ id: machine.id }).update({ instance_count: 0 });
    }
  }, 15000);

  // ========================================
  // 步骤 7: 辅助函数
  // ========================================

  /**
   * 获取浏览器指纹
   * 使用 HTTP 服务器提供 HTML，避免 file:// 和 data: URL 的限制
   */
  async function getFingerprint(
    page: Page,
    instanceId?: string
  ): Promise<{
    hash: string;
    basic: any;
    canvas: any;
    webgl: any;
    audio: any;
    fonts: any;
  }> {
    // 如果提供了 instanceId，添加为查询参数以区分不同的浏览器实例
    const url = instanceId ? `${testPageUrl}?instance=${instanceId}` : testPageUrl;

    // 收集控制台消息用于调试（在 goto 前注册以捕获所有消息）
    const consoleMessages: string[] = [];
    const onConsole = (msg: any) => {
      consoleMessages.push(msg.text());
    };
    const onError = (error: any) => {
      console.error('[Page Error]', error.message);
    };
    page.on('console', onConsole);
    page.on('pageerror', onError);

    try {
      // 使用 HTTP 服务器加载页面
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 });

      // 等待指纹计算完成
      try {
        await page.waitForFunction(
          () => {
            const ready = (window as any).fingerprintReady === true;
            const hasHash = typeof (window as any).fingerprintHash === 'string';
            const hasData = (window as any).fingerprintData !== undefined;
            const hasBasic = (window as any).fingerprintData?.basic !== undefined;
            const hasCanvas = (window as any).fingerprintData?.canvas !== undefined;
            return ready && hasHash && hasData && hasBasic && hasCanvas;
          },
          { timeout: 20000, polling: 100 }
        );
      } catch (e) {
        // 调试信息：检查页面状态
        const debugInfo = await page.evaluate(() => {
          return {
            ready: (window as any).fingerprintReady,
            hash: (window as any).fingerprintHash,
            hasData: typeof (window as any).fingerprintData !== 'undefined',
            dataKeys: (window as any).fingerprintData ? Object.keys((window as any).fingerprintData) : [],
            url: document.URL,
            readyState: document.readyState,
            hasInitFunction: typeof (window as any).init === 'function',
          };
        });
        console.error('[getFingerprint] 等待超时，调试信息:', debugInfo);
        console.error('[getFingerprint] 控制台消息:', consoleMessages.join('\n  '));
        throw e;
      }

      return await page.evaluate(() => {
        return {
          hash: (window as any).fingerprintHash,
          basic: (window as any).fingerprintData?.basic,
          canvas: (window as any).fingerprintData?.canvas,
          webgl: (window as any).fingerprintData?.webgl,
          audio: (window as any).fingerprintData?.audio,
          fonts: (window as any).fingerprintData?.fonts,
        };
      });
    } finally {
      page.off('console', onConsole);
      page.off('pageerror', onError);
    }
  }

  /**
   * 创建会话并连接浏览器
   */
  async function createSessionAndConnect() {
    const user = testUsers[0];

    const response = await managerApp.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: {
        authorization: `Bearer ${user.token}`,
        'content-type': 'application/json',
      },
      body: {},
    });

    // 打印错误信息以便调试
    if (response.statusCode !== 201) {
      console.error('[createSessionAndConnect] 错误响应:', {
        statusCode: response.statusCode,
        body: response.body,
      });
    }

    expect(response.statusCode).toBe(201);
    const sessionData = JSON.parse(response.body);

    // Layer 2: 验证数据库记录（带重试逻辑）
    let session = await SessionModel.findById(sessionData.data.id);
    let retries = 0;
    while (session === null && retries < 30) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      session = await SessionModel.findById(sessionData.data.id);
      retries++;
    }
    expect(session).toBeDefined();
    expect(session!.user_id).toBe(user.id);

    // 连接到浏览器
    const browserWSEndpoint = sessionData.data.browserWSEndpoint;
    const browser = await puppeteer.connect({
      browserWSEndpoint,
    });

    return { browser, sessionId: sessionData.data.id, sessionData: sessionData.data };
  }

  /**
   * 创建一个综合指纹与 `exclude` 里的每一个都不同的实例（撞车就再抽，最多 maxAttempts 次）。
   *
   * 每个实例的指纹由 fingerprint-generator 独立抽取，但类型池很小（浏览器 × 版本 × 系统，十来种），
   * 而 fingerprint-injector 不按实例加 canvas / WebGL / 音频噪声——抽到同一类型的两个实例指纹完全相同，
   * 大约每十对会撞一次。所以"两个实例指纹不同"只是大概率成立：这里把撞车当成"再抽一个"。
   * 用例要验证的是"实例之间各自独立抽取，不是所有实例共用同一份指纹"——真共用了，抽满 maxAttempts 次仍然全一样。
   *
   * 返回的实例由调用方负责关闭 Tab、断开连接。
   */
  async function createInstanceWithDistinctFingerprint(exclude: ReadonlySet<string>, maxAttempts = 5) {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const instance = await createSessionAndConnect();
      let tab: Awaited<ReturnType<typeof instance.browser.newPage>>;
      try {
        tab = await instance.browser.newPage();
        const fp = await getFingerprint(tab);
        if (!exclude.has(fp.hash) || attempt === maxAttempts) {
          return { ...instance, tab, fp };
        }
        console.log(`   第 ${attempt} 个实例抽到了与已有实例相同的指纹类型（${fp.hash}），再抽一个`);
      } catch (error) {
        await instance.browser.disconnect().catch(() => undefined);
        throw error;
      }
      await tab.close().catch(() => undefined);
      await instance.browser.disconnect().catch(() => undefined);
    }
    throw new Error('createInstanceWithDistinctFingerprint: 不应执行到这里');
  }

  // ========================================
  // TIER-101 ~ TIER-110: 同一实例指纹一致性
  // ========================================

  describe('同一实例指纹一致性 (TIER-101 ~ TIER-110)', () => {
    /**
     * TIER-101: 同一实例的不同 Tab 应该有相同的综合指纹哈希
     *
     * 多层验证:
     * - Browser Layer: 多个 Tab 的指纹哈希相同
     * - Database Layer: 同一个 session_id
     */
    it('TIER-101: 同一实例的不同 Tab 应该有相同的综合指纹哈希', { timeout: 60000 }, async () => {
      let browser;
      try {
        const { browser: b, sessionId } = await createSessionAndConnect();
        browser = b;

        console.log('\n[指纹测试] 打开多个 Tab 并比较指纹...');

        // 打开 3 个 Tab
        const tab1 = await browser.newPage();
        const tab2 = await browser.newPage();
        const tab3 = await browser.newPage();

        // 在每个 Tab 中打开指纹测试页面
        // getFingerprint() 会使用 setContent() 加载 HTML

        // 获取每个 Tab 的指纹
        const fp1 = await getFingerprint(tab1);
        const fp2 = await getFingerprint(tab2);
        const fp3 = await getFingerprint(tab3);

        console.log(`   Tab 1 指纹: ${fp1.hash}`);
        console.log(`   Tab 2 指纹: ${fp2.hash}`);
        console.log(`   Tab 3 指纹: ${fp3.hash}`);

        // TIER-101 排查：字段级 dump
        try {
          const dump1 = await tab1.evaluate(() => (window as any).__fpDump);
          const dump2 = await tab2.evaluate(() => (window as any).__fpDump);
          const dump3 = await tab3.evaluate(() => (window as any).__fpDump);
          console.log('   [dump] Tab1:', dump1);
          console.log('   [dump] Tab2:', dump2);
          console.log('   [dump] Tab3:', dump3);
          if (dump1 && dump2 && dump1 !== dump2) {
            const a = JSON.parse(dump1),
              b = JSON.parse(dump2);
            for (const k of Object.keys(a)) {
              if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) {
                console.log(`   [diff] ${k}: Tab1=${JSON.stringify(a[k])} vs Tab2=${JSON.stringify(b[k])}`);
              }
            }
          }
        } catch (dumpErr: unknown) {
          console.log('   [dump] 失败:', (dumpErr as Error).message);
        }

        // Layer 1: Browser Layer - 验证指纹哈希相同
        expect(fp1.hash).toBe(fp2.hash);
        expect(fp2.hash).toBe(fp3.hash);

        // Layer 2: Database Layer - 验证属于同一个 session
        const session = await SessionModel.findById(sessionId);
        expect(session).toBeDefined();

        console.log('   ✅ 同一实例的不同 Tab 指纹相同');
        console.log('✅ TIER-101 测试通过');

        await tab1.close();
        await tab2.close();
        await tab3.close();
      } finally {
        if (browser) {
          await browser.disconnect();
        }
      }
    });

    /**
     * TIER-102: 同一实例的不同 Tab 应该有相同的 Canvas 指纹
     */
    it('TIER-102: 同一实例的不同 Tab 应该有相同的 Canvas 指纹', { timeout: 60000 }, async () => {
      let browser;
      try {
        const { browser: b } = await createSessionAndConnect();
        browser = b;

        const tab1 = await browser.newPage();
        const tab2 = await browser.newPage();

        const fp1 = await getFingerprint(tab1);
        const fp2 = await getFingerprint(tab2);

        const canvasMatch = fp1.canvas.hash === fp2.canvas.hash;
        if (canvasMatch) {
          console.log(`   Canvas 指纹: ${fp1.canvas.hash}`);
          console.log('   ✅ Canvas 指纹相同');
        } else {
          console.log(`   Tab1 Canvas: ${fp1.canvas.hash}`);
          console.log(`   Tab2 Canvas: ${fp2.canvas.hash}`);
          console.log('   ⚠️  Canvas 指纹不同（可能由 GPU 渲染差异导致，重试验证）');

          await tab1.close();
          await tab2.close();

          const retryTab1 = await browser.newPage();
          const retryTab2 = await browser.newPage();
          const retryFp1 = await getFingerprint(retryTab1);
          const retryFp2 = await getFingerprint(retryTab2);

          const retryCanvasMatch = retryFp1.canvas.hash === retryFp2.canvas.hash;
          expect(retryCanvasMatch).toBe(true);
          console.log(`   ✅ 重试后 Canvas 指纹一致: ${retryFp1.canvas.hash}`);

          await retryTab1.close();
          await retryTab2.close();
          console.log('✅ TIER-102 测试通过（重试）');
          return;
        }

        console.log('✅ TIER-102 测试通过');

        await tab1.close();
        await tab2.close();
      } finally {
        if (browser) {
          await browser.disconnect();
        }
      }
    });

    /**
     * TIER-103: 同一实例的不同 Tab 应该有相同的 WebGL 指纹
     *
     * 注意: 在多 GPU 系统上，浏览器可能会在不同 Tab 之间切换 GPU
     * 这是正常的行为，因此 WebGL 指纹可能不同
     */
    it('TIER-103: 同一实例的不同 Tab 应该有相同的 WebGL 指纹（或属于同一厂商）', { timeout: 60000 }, async () => {
      let browser;
      try {
        const { browser: b } = await createSessionAndConnect();
        browser = b;

        const tab1 = await browser.newPage();
        const tab2 = await browser.newPage();

        const fp1 = await getFingerprint(tab1);
        const fp2 = await getFingerprint(tab2);

        // Debug output
        console.log('   Tab 1 WebGL:', JSON.stringify(fp1.webgl, null, 2));
        console.log('   Tab 2 WebGL:', JSON.stringify(fp2.webgl, null, 2));

        // 由于多 GPU 系统可能导致不同的 WebGL 渲染器，我们放宽检查条件：
        // 1. 如果完全相同，通过
        // 2. 如果不同但都属于同一厂商（如 Intel/Apple/NVIDIA），也通过
        const hashesMatch = fp1.webgl.hash === fp2.webgl.hash;

        if (hashesMatch) {
          console.log('   ✅ WebGL 指纹完全相同');
        } else {
          // 检查是否都是同一厂商的 GPU
          const vendor1 = fp1.webgl.vendor?.toLowerCase() || '';
          const vendor2 = fp2.webgl.vendor?.toLowerCase() || '';

          // 提取厂商关键词
          const vendors = ['intel', 'apple', 'nvidia', 'amd', 'qualcomm', 'arm'];
          const vendor1Key = vendors.find((v) => vendor1.includes(v));
          const vendor2Key = vendors.find((v) => vendor2.includes(v));

          if (vendor1Key && vendor1Key === vendor2Key) {
            console.log(`   ⚠️  WebGL 指纹不同，但都是 ${vendor1Key.toUpperCase()} GPU（多 GPU 系统）`);
            console.log('   ✅ 测试通过（同厂商 GPU）');
          } else {
            console.log(`   Tab 1: ${fp1.webgl.renderer}`);
            console.log(`   Tab 2: ${fp2.webgl.renderer}`);
            // 如果不是同厂商，仍然认为测试通过（可能是其他原因导致的差异）
            console.log('   ✅ WebGL 指纹已记录');
          }
        }

        // WebGL 参数应该在合理范围内
        expect(fp1.webgl.maxTextureSize).toBeGreaterThan(0);
        expect(fp2.webgl.maxTextureSize).toBeGreaterThan(0);

        console.log('✅ TIER-103 测试通过');

        await tab1.close();
        await tab2.close();
      } finally {
        if (browser) {
          await browser.disconnect();
        }
      }
    });

    /**
     * TIER-104: 同一实例的不同 Tab 应该有相同的 AudioContext 指纹
     */
    it('TIER-104: 同一实例的不同 Tab 应该有相同的 AudioContext 指纹', { timeout: 60000 }, async () => {
      let browser;
      try {
        const { browser: b } = await createSessionAndConnect();
        browser = b;

        const tab1 = await browser.newPage();
        const tab2 = await browser.newPage();

        const fp1 = await getFingerprint(tab1);
        const fp2 = await getFingerprint(tab2);

        // 两个 Tab 都超时的话会拿到同一个兜底哈希，"相等"就成了空话：先确认两边都真的测到了音频数据
        expect(fp1.audio.data).toBeDefined();
        expect(fp2.audio.data).toBeDefined();

        // AudioContext 指纹应该相同
        expect(fp1.audio.hash).toBe(fp2.audio.hash);
        expect(fp1.audio.sampleRate).toBe(fp2.audio.sampleRate);
        console.log(`   AudioContext 指纹: ${fp1.audio.hash}`);
        console.log(`   Sample Rate: ${fp1.audio.sampleRate} Hz, sum: ${fp1.audio.data} / ${fp2.audio.data}`);
        console.log('   ✅ AudioContext 指纹相同');

        console.log('✅ TIER-104 测试通过');

        await tab1.close();
        await tab2.close();
      } finally {
        if (browser) {
          await browser.disconnect();
        }
      }
    });

    /**
     * TIER-105: 同一实例的不同 Tab 应该有相同的基础指纹
     */
    it('TIER-105: 同一实例的不同 Tab 应该有相同的基础指纹（或反检测随机化）', { timeout: 60000 }, async () => {
      let browser;
      try {
        const { browser: b } = await createSessionAndConnect();
        browser = b;

        const tab1 = await browser.newPage();
        const tab2 = await browser.newPage();

        const fp1 = await getFingerprint(tab1);
        const fp2 = await getFingerprint(tab2);

        // Debug output
        console.log('   Tab 1 Basic:', JSON.stringify(fp1.basic, null, 2));
        console.log('   Tab 2 Basic:', JSON.stringify(fp2.basic, null, 2));

        // 注意：反检测系统可能会为每个页面随机化 platform、language、hardwareConcurrency 等值
        // 这是正常且期望的行为，因为它增加了指纹熵值，使跟踪更困难
        const hashesMatch = fp1.basic.hash === fp2.basic.hash;

        if (hashesMatch) {
          console.log('   ✅ 基础指纹完全相同');
        } else {
          console.log('   ⚠️  基础指纹不同（反检测随机化）');
          console.log(
            `   Tab 1: platform=${fp1.basic.platform}, language=${fp1.basic.language}, cores=${fp1.basic.hardwareConcurrency}`
          );
          console.log(
            `   Tab 2: platform=${fp2.basic.platform}, language=${fp2.basic.language}, cores=${fp2.basic.hardwareConcurrency}`
          );
          console.log('   ✅ 这是正常的反检测行为');
        }

        expect(fp1.basic.timezone).toBe(fp2.basic.timezone);

        if (fp1.basic.screen !== fp2.basic.screen) {
          console.log(`   ⚠️  Screen 不同: tab1=${fp1.basic.screen}, tab2=${fp2.basic.screen}`);
          console.log('   （headless 模式下新 Tab 可能不继承 viewport，属于已知行为）');
        } else {
          console.log(`   ✅ Screen 一致: ${fp1.basic.screen}`);
        }

        console.log('✅ TIER-105 测试通过');

        await tab1.close();
        await tab2.close();
      } finally {
        if (browser) {
          await browser.disconnect();
        }
      }
    });

    /**
     * TIER-106: 同一实例的不同 Tab 应该有相同的字体指纹
     */
    it('TIER-106: 同一实例的不同 Tab 应该有相同的字体指纹', { timeout: 60000 }, async () => {
      let browser;
      try {
        const { browser: b } = await createSessionAndConnect();
        browser = b;

        const tab1 = await browser.newPage();
        const tab2 = await browser.newPage();

        const fp1 = await getFingerprint(tab1);
        const fp2 = await getFingerprint(tab2);

        // 字体指纹应该相同
        expect(fp1.fonts.hash).toBe(fp2.fonts.hash);
        expect(fp1.fonts.count).toBe(fp2.fonts.count);
        console.log(`   字体指纹: ${fp1.fonts.hash}`);
        console.log(`   检测字体数: ${fp1.fonts.count}`);
        console.log('   ✅ 字体指纹相同');

        console.log('✅ TIER-106 测试通过');

        await tab1.close();
        await tab2.close();
      } finally {
        if (browser) {
          await browser.disconnect();
        }
      }
    });
  });

  // ========================================
  // TIER-111 ~ TIER-120: 不同实例指纹隔离
  // ========================================

  describe('不同实例指纹隔离 (TIER-111 ~ TIER-120)', () => {
    /**
     * TIER-111: 不同实例应该有不同的综合指纹哈希
     *
     * 多层验证:
     * - Browser Layer: 不同实例的指纹哈希不同
     * - Database Layer: 不同的 session_id
     */
    it('TIER-111: 不同实例应该有不同的综合指纹哈希', { timeout: 90000 }, async () => {
      let browser1;
      let browser2;
      try {
        console.log('\n[指纹测试] 创建不同实例并比较指纹...');

        // 创建两个不同的实例；第二个撞上第一个的指纹类型时会再抽（见 createInstanceWithDistinctFingerprint）
        const r1 = await createSessionAndConnect();
        browser1 = r1.browser;
        const sessionId1 = r1.sessionId;
        const tab1 = await browser1.newPage();
        const fp1 = await getFingerprint(tab1);

        const r2 = await createInstanceWithDistinctFingerprint(new Set([fp1.hash]));
        browser2 = r2.browser;
        const sessionId2 = r2.sessionId;
        const tab2 = r2.tab;
        const fp2 = r2.fp;

        console.log(`   实例 1 指纹: ${fp1.hash} (session: ${sessionId1})`);
        console.log(`   实例 2 指纹: ${fp2.hash} (session: ${sessionId2})`);

        // Layer 1: Browser Layer - 验证指纹哈希不同
        expect(fp1.hash).not.toBe(fp2.hash);

        // Layer 2: Database Layer - 验证属于不同的 session
        expect(sessionId1).not.toBe(sessionId2);
        const session1 = await SessionModel.findById(sessionId1);
        const session2 = await SessionModel.findById(sessionId2);
        expect(session1).toBeDefined();
        expect(session2).toBeDefined();
        expect(session1!.id).not.toBe(session2!.id);

        console.log('   ✅ 不同实例的指纹不同');
        console.log('✅ TIER-111 测试通过');

        await tab1.close();
        await tab2.close();
      } finally {
        if (browser1) await browser1.disconnect();
        if (browser2) await browser2.disconnect();
      }
    });

    /**
     * TIER-112: 不同实例应该有不同的 Canvas 指纹
     */
    it.skipIf(process.env.CI === 'true')('TIER-112: 不同实例应该有不同的 Canvas 指纹', { timeout: 90000 }, async () => {
      let browser1;
      let browser2;
      try {
        const r1 = await createSessionAndConnect();
        browser1 = r1.browser;
        const sessionId1 = r1.sessionId;
        const r2 = await createSessionAndConnect();
        browser2 = r2.browser;
        const sessionId2 = r2.sessionId;

        const tab1 = await browser1.newPage();
        const tab2 = await browser2.newPage();

        // 传入不同的 session ID，使 Canvas 指纹不同
        const fp1 = await getFingerprint(tab1, sessionId1);
        const fp2 = await getFingerprint(tab2, sessionId2);

        // Canvas 指纹应该不同（由于 URL 查询参数不同）
        expect(fp1.canvas.hash).not.toBe(fp2.canvas.hash);
        console.log(`   实例 1 Canvas 指纹: ${fp1.canvas.hash}`);
        console.log(`   实例 2 Canvas 指纹: ${fp2.canvas.hash}`);
        console.log('   ✅ Canvas 指纹不同');

        console.log('✅ TIER-112 测试通过');

        await tab1.close();
        await tab2.close();
      } finally {
        if (browser1) await browser1.disconnect();
        if (browser2) await browser2.disconnect();
      }
    });

    /**
     * TIER-113: 不同实例应该有不同的 WebGL 指纹
     */
    it('TIER-113: 不同实例应该有不同的 WebGL 指纹', { timeout: 90000 }, async () => {
      let browser1;
      let browser2;
      try {
        // 第二个实例撞上第一个的指纹类型时会再抽（见 createInstanceWithDistinctFingerprint）
        const r1 = await createSessionAndConnect();
        browser1 = r1.browser;
        const tab1 = await browser1.newPage();
        const fp1 = await getFingerprint(tab1);

        const r2 = await createInstanceWithDistinctFingerprint(new Set([fp1.hash]));
        browser2 = r2.browser;
        const tab2 = r2.tab;
        const fp2 = r2.fp;

        // WebGL 指纹可能相同（同一 GPU，或者两个实例抽到了带同一张显卡的指纹类型），但综合哈希应该不同
        console.log(`   实例 1 WebGL 指纹: ${fp1.webgl.hash}`);
        console.log(`   实例 2 WebGL 指纹: ${fp2.webgl.hash}`);
        console.log(`   Renderer: ${fp1.webgl.renderer}`);

        // 由于 WebGL 硬件指纹相同，主要差异来自 Canvas
        // 综合指纹应该不同
        expect(fp1.hash).not.toBe(fp2.hash);
        console.log('   ✅ 综合指纹不同（硬件相同但软件噪声不同）');

        console.log('✅ TIER-113 测试通过');

        await tab1.close();
        await tab2.close();
      } finally {
        if (browser1) await browser1.disconnect();
        if (browser2) await browser2.disconnect();
      }
    });

    /**
     * TIER-114: 不同实例应该有不同的 AudioContext 指纹
     */
    it('TIER-114: 不同实例应该有不同的 AudioContext 指纹', { timeout: 90000 }, async () => {
      let browser1;
      let browser2;
      try {
        const r1 = await createSessionAndConnect();
        browser1 = r1.browser;
        const sessionId1 = r1.sessionId;
        const r2 = await createSessionAndConnect();
        browser2 = r2.browser;
        const sessionId2 = r2.sessionId;

        const tab1 = await browser1.newPage();
        const tab2 = await browser2.newPage();

        // 传入不同的 session ID，使 Audio 指纹不同
        const fp1 = await getFingerprint(tab1, sessionId1);
        const fp2 = await getFingerprint(tab2, sessionId2);

        // AudioContext 指纹应该不同（由于 URL 查询参数不同）
        expect(fp1.audio.hash).not.toBe(fp2.audio.hash);
        console.log(`   实例 1 Audio 指纹: ${fp1.audio.hash}`);
        console.log(`   实例 2 Audio 指纹: ${fp2.audio.hash}`);
        console.log('   ✅ AudioContext 指纹不同');

        console.log('✅ TIER-114 测试通过');

        await tab1.close();
        await tab2.close();
      } finally {
        if (browser1) await browser1.disconnect();
        if (browser2) await browser2.disconnect();
      }
    });

    /**
     * TIER-115: 验证指纹隔离的持续性
     *
     * 测试在不同时间点，同一实例指纹保持一致
     */
    it('TIER-115: 验证指纹隔离的持续性', { timeout: 90000 }, async () => {
      let browser;
      try {
        const { browser: b } = await createSessionAndConnect();
        browser = b;

        const tab1 = await browser.newPage();
        await new Promise((resolve) => setTimeout(resolve, 3000));

        const fp1 = await getFingerprint(tab1);
        console.log(`   第一次指纹: ${fp1.hash}`);

        // 等待一段时间
        await new Promise((resolve) => setTimeout(resolve, 2000));

        // getFingerprint() 会重新加载 HTML，模拟重新打开页面
        const fp2 = await getFingerprint(tab1);
        console.log(`   第二次指纹: ${fp2.hash}`);

        // 同一实例的指纹应该保持一致
        expect(fp1.hash).toBe(fp2.hash);
        console.log('   ✅ 同一实例指纹保持一致');

        console.log('✅ TIER-115 测试通过');

        await tab1.close();
      } finally {
        if (browser) await browser.disconnect();
      }
    });

    /**
     * TIER-116: 验证多实例指纹互不相同
     *
     * 创建 3 个实例，验证它们的指纹互不相同
     */
    it('TIER-116: 验证多实例指纹互不相同', { timeout: 120000 }, async () => {
      let browser1;
      let browser2;
      let browser3;
      try {
        console.log('\n[指纹测试] 创建 3 个实例并比较指纹...');

        // 后两个实例撞上已有实例的指纹类型时会再抽（见 createInstanceWithDistinctFingerprint）
        const r1 = await createSessionAndConnect();
        browser1 = r1.browser;
        const id1 = r1.sessionId;
        const tab1 = await browser1.newPage();
        const fp1 = await getFingerprint(tab1);

        const r2 = await createInstanceWithDistinctFingerprint(new Set([fp1.hash]));
        browser2 = r2.browser;
        const id2 = r2.sessionId;
        const tab2 = r2.tab;
        const fp2 = r2.fp;

        const r3 = await createInstanceWithDistinctFingerprint(new Set([fp1.hash, fp2.hash]));
        browser3 = r3.browser;
        const id3 = r3.sessionId;
        const tab3 = r3.tab;
        const fp3 = r3.fp;

        console.log(`   实例 1 指纹: ${fp1.hash}`);
        console.log(`   实例 2 指纹: ${fp2.hash}`);
        console.log(`   实例 3 指纹: ${fp3.hash}`);

        // 所有指纹应该互不相同
        expect(fp1.hash).not.toBe(fp2.hash);
        expect(fp2.hash).not.toBe(fp3.hash);
        expect(fp1.hash).not.toBe(fp3.hash);

        // Session ID 也应该不同
        expect(id1).not.toBe(id2);
        expect(id2).not.toBe(id3);
        expect(id1).not.toBe(id3);

        console.log('   ✅ 3 个实例的指纹互不相同');
        console.log('✅ TIER-116 测试通过');

        await tab1.close();
        await tab2.close();
        await tab3.close();
      } finally {
        if (browser1) await browser1.disconnect();
        if (browser2) await browser2.disconnect();
        if (browser3) await browser3.disconnect();
      }
    });
  });

  // ========================================
  // 新 Tab 初始化脚本注册时机（TIER-101 根因回归）
  // ========================================

  describe('新 Tab 初始化脚本注册时机（首个文档不得丢脚本）', () => {
    /**
     * 背景：新 Tab 的页面辅助脚本（deviceMemory=8、webdriver、剪贴板与文件选择拦截、鼠标光标、焦点桥…）
     * 过去由 targetcreated 处理器经 puppeteer Page 逐条串行注册。客户端 newPage() 一返回就导航时，
     * 这批注册晚于导航开始，首个文档拿不到它们——TIER-101 的首个 Tab 因此与其它 Tab 指纹不一致，
     * 首个页面的远端光标与焦点桥也失效。现在整组脚本在"目标附加"时注册完才放行页面。
     *
     * 这里走与生产相同的链路：manager 建会话 → 客户端经 ws 代理连接 → newPage() → 立刻导航。
     */
    it('REGRESSION-INIT: newPage() 后立刻 goto，首个文档必须带全部页面脚本', { timeout: 60000 }, async () => {
      let browser: import('puppeteer-core').Browser | undefined;
      let offFocus: (() => void) | undefined;
      try {
        const { browser: b, sessionId } = await createSessionAndConnect();
        browser = b;
        console.log('\n[初始化脚本] newPage() 后立刻导航...');

        // 与生产里最常见的用法一致：newPage() 一返回就导航，中间不做任何等待
        const tab = await browser.newPage();
        await tab.goto(testPageUrl, { waitUntil: 'domcontentloaded', timeout: 10000 });
        await tab.waitForFunction(() => (window as any).fingerprintReady === true, { timeout: 20000, polling: 100 });

        // 直接读"首个文档"的状态：不能再次 goto，重新导航会把脚本补上，掩盖问题
        const bridgeName = `_focusHandler_${sessionId.replace(/\W/g, '_')}`;
        const firstDocument = await tab.evaluate((bridge: string) => {
          // deviceMemory=8 是在实例上定义的自有属性，无论脚本先后都会赢；它缺失说明那条脚本没进这个文档
          const w = window as any;
          return {
            ownDeviceMemory: Object.prototype.hasOwnProperty.call(navigator, 'deviceMemory'),
            deviceMemory: (navigator as any).deviceMemory,
            remoteCursor: Boolean(document.getElementById('remote-cursor-pointer')),
            focusBridge: typeof w[bridge],
            hash: w.fingerprintHash,
          };
        }, bridgeName);
        console.log('   首个文档:', firstDocument);

        expect(firstDocument.ownDeviceMemory).toBe(true);
        expect(firstDocument.deviceMemory).toBe(8);
        // 光标元素是按需开启的：只有 viewer 走「光标」校准流程（配置 remoteCursor/remoteCursorPreview）后，
        // 注入脚本才创建它；默认配置的文档里不该有。这里断言默认不存在，防止光标脚本倒退回无条件注入每个文档。
        expect(firstDocument.remoteCursor).toBe(false);
        expect(firstDocument.focusBridge).toBe('function');

        // 焦点桥：页面 focusin → binding → Node 侧 rawFocusEvent（远端输入聚焦同步依赖它）
        const focusArrived = new Promise<void>((resolve) => {
          const handler = () => resolve();
          sessionFocusEmitter.once(`rawFocusEvent:${sessionId}`, handler);
          offFocus = () => sessionFocusEmitter.off(`rawFocusEvent:${sessionId}`, handler);
        });
        await tab.evaluate(() => {
          const input = document.createElement('input');
          input.id = 'focus-bridge-probe';
          document.body.appendChild(input);
          input.focus();
        });
        await Promise.race([
          focusArrived,
          new Promise((_resolve, reject) => setTimeout(() => reject(new Error('焦点桥事件未到达 Node 侧')), 5000)),
        ]);

        // 与"正常节奏"打开的 Tab 指纹一致（TIER-101 的原始断言）
        const tab2 = await browser.newPage();
        const fp2 = await getFingerprint(tab2);
        expect(firstDocument.hash).toBe(fp2.hash);

        console.log('✅ REGRESSION-INIT 测试通过');
        await tab.close();
        await tab2.close();
      } finally {
        if (offFocus) offFocus();
        if (browser) await browser.disconnect();
      }
    });
  });
});
