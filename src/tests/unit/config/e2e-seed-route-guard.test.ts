import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * B-08a 守卫：ENABLE_E2E_TEST_ROUTES 只允许出现在端到端环境（docker-compose.e2e.yml）。
 * 生产 compose 与部署工作流里一旦出现这个变量，生产环境就会开放造数接口——这里盯死。
 *
 * 注意：第一条断言是「文件确实读到了」（内容非空），读不到就失败，绝不静默跳过。
 */

const PROD_COMPOSE_PATH = join(process.cwd(), 'docker', 'docker-compose.prod.yml');
const DEPLOY_WORKFLOW_PATH = join(process.cwd(), '.github', 'workflows', 'deploy-prod.yml');
const E2E_COMPOSE_PATH = join(process.cwd(), 'docker', 'docker-compose.e2e.yml');

const FLAG = 'ENABLE_E2E_TEST_ROUTES';

describe('生产文件不得开启端到端造数接口（B-08a 守卫）', () => {
  it('docker/docker-compose.prod.yml 确实读到了内容（防空跑）', () => {
    const content = readFileSync(PROD_COMPOSE_PATH, 'utf-8');
    expect(content.length).toBeGreaterThan(0);
  });

  it('.github/workflows/deploy-prod.yml 确实读到了内容（防空跑）', () => {
    const content = readFileSync(DEPLOY_WORKFLOW_PATH, 'utf-8');
    expect(content.length).toBeGreaterThan(0);
  });

  it('docker/docker-compose.prod.yml 不出现 ENABLE_E2E_TEST_ROUTES', () => {
    const content = readFileSync(PROD_COMPOSE_PATH, 'utf-8');
    expect(content.includes(FLAG)).toBe(false);
  });

  it('.github/workflows/deploy-prod.yml 不出现 ENABLE_E2E_TEST_ROUTES', () => {
    const content = readFileSync(DEPLOY_WORKFLOW_PATH, 'utf-8');
    expect(content.includes(FLAG)).toBe(false);
  });

  // 对照组：判定逻辑本身有效——合法持有一份的端到端 compose 必须能被同一个判定识出来
  it('对照组：docker-compose.e2e.yml 里必须出现 ENABLE_E2E_TEST_ROUTES（证明判定不是恒假）', () => {
    const content = readFileSync(E2E_COMPOSE_PATH, 'utf-8');
    expect(content.length).toBeGreaterThan(0);
    expect(content.includes(FLAG)).toBe(true);
  });
});
