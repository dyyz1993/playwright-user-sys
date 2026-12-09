import type { Page } from '@playwright/test';
import {
  applyTheme,
  consoleUrl,
  expect,
  expectNoAxeViolations,
  TEST,
  visibleRow,
  waitForApi,
  waitForRouteSettled,
} from './fixtures';

/** 重新拉取机器列表（造数后让页面看到最新数据，不用整页刷新） */
async function refreshMachines(page: Page): Promise<void> {
  const listReq = waitForApi(page, '/api/admin/machines');
  await page.getByTestId('machine-refresh').click();
  await listReq;
}

TEST.describe('机器管理（machines）', () => {
  // 对齐巡检刻度要等下一个刻度（最多 5 秒），见 monitor-guard.ts
  TEST.describe.configure({ timeout: 120_000 });

  TEST('真实机器列表、在线/繁忙/离线状态展示、筛选与详情抽屉', async ({ adminPage, consoleBaseURL, guard }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/machines'));
    await expect(adminPage.getByTestId('machines-table')).toBeVisible();
    await expect(adminPage.getByTestId('machine-count')).toContainText(/共 \d+ 台机器/);

    // 在线 / 繁忙 会被机器巡检改写成离线：现造一份，并在两个巡检刻度之间断言（见 monitor-guard.ts）
    const live = await guard.freshLive(async (data) => {
      await refreshMachines(adminPage);
      const onlineRow = visibleRow(adminPage, data.machines.onlineId);
      const busyRow = visibleRow(adminPage, data.machines.busyId);
      const offlineRow = visibleRow(adminPage, data.machines.offlineId);

      await expect(onlineRow).toBeVisible();
      await expect(busyRow).toBeVisible();
      await expect(offlineRow).toBeVisible();
      await expect(onlineRow).toContainText('在线');
      await expect(busyRow).toContainText('繁忙');
      await expect(offlineRow).toContainText('离线');
      await expect(offlineRow.getByTestId('machine-row-restart')).toBeDisabled();
    });

    // 以下断言不依赖机器仍在线
    // 筛选离线机器
    const filterReq = waitForApi(
      adminPage,
      '/api/admin/machines',
      (url) => url.searchParams.get('status') === 'offline'
    );
    await adminPage.getByTestId('machine-status-filter').click();
    await adminPage.getByRole('option', { name: '离线' }).click();
    await filterReq;
    await expect(adminPage).toHaveURL(/status=offline/);
    await expect(visibleRow(adminPage, live.machines.offlineId)).toBeVisible();

    // 清除筛选后按主机名搜索
    await adminPage.getByRole('button', { name: '清除筛选' }).click();
    await expect(adminPage).not.toHaveURL(/status=offline/);

    const searchReq = waitForApi(
      adminPage,
      '/api/admin/machines',
      (url) => url.searchParams.get('search') === live.machines.busyHostname
    );
    await adminPage.getByTestId('machine-search').fill(live.machines.busyHostname);
    await searchReq;
    await expect(visibleRow(adminPage, live.machines.busyId)).toBeVisible();

    // 打开详情抽屉，核对关键信息与过高/偏高指标徽标及会话区块
    await visibleRow(adminPage, live.machines.busyId).getByText(live.machines.busyHostname).click();
    const drawer = adminPage.getByTestId('machine-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText(live.machines.busyHostname);
    await expect(drawer).toContainText('192.0.2.12');
    await expect(drawer).toContainText('过高');
    await expect(drawer.getByTestId('machine-sessions')).toBeVisible();
    await expect(drawer.getByTestId('machine-sessions-all')).toBeVisible();

    await adminPage.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
  });

  TEST('机器详情抽屉能列出这台机器的进行中会话（接口 500 回归）', async ({ adminPage, consoleBaseURL, guard }) => {
    // 线上故障：抽屉请求 GET /api/machines/:id/sessions?status=active&limit=50，当这台机器
    // 有活跃会话时，接口曾把内存里的实时状态对象（缺 end_time 等必填字段）直接当响应返回，
    // 序列化阶段抛 "end_time" is required! → 500，抽屉里会话区块显示「加载失败」。
    // 这里现造一台在线机器 + 两条进行中会话（护栏保证断言期间不被巡检结算），打开抽屉核对列表内容。
    const live = await guard.freshLive(async (data) => {
      await adminPage.goto(consoleUrl(consoleBaseURL, '/machines'));
      await expect(adminPage.getByTestId('machines-table')).toBeVisible();

      await visibleRow(adminPage, data.machines.onlineId).getByText(data.machines.onlineHostname).click();
      const drawer = adminPage.getByTestId('machine-drawer');
      await expect(drawer).toBeVisible();

      const sessionsBlock = drawer.getByTestId('machine-sessions');
      await expect(sessionsBlock).toBeVisible();
      // onlineId 机器上有 connected + created 两条进行中会话（shortId：前 8 位 + …）
      await expect(sessionsBlock).toContainText('进行中 2 个');
      await expect(sessionsBlock.getByTestId('machine-sessions-error')).toHaveCount(0);
      await expect(sessionsBlock).toContainText(`${data.sessions.connectedId.slice(0, 8)}…`);
      await expect(sessionsBlock).toContainText(`${data.sessions.createdId.slice(0, 8)}…`);
      // 进行中区块不包含已断开的会话
      await expect(sessionsBlock).not.toContainText(`${data.sessions.disconnectedId.slice(0, 8)}…`);
      return data;
    });
    expect(live.sessions.connectedId).toBeTruthy();
  });

  TEST('新增机器、完整回填编辑五字段与删除机器闭环', async ({ adminPage, consoleBaseURL, seeded }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/machines'));
    await expect(adminPage.getByTestId('machines-table')).toBeVisible();

    const suffix = Date.now().toString(36);
    const createdHost = `${seeded.prefix}added_${suffix}`;
    const renamedHost = `${seeded.prefix}edited_${suffix}`;
    const octet = 100 + (Date.now() % 140);
    const createdIp = `192.0.2.${octet}`;

    // 1. 新增机器
    await adminPage.getByTestId('machine-create').click();
    await expect(adminPage.getByTestId('machine-form')).toBeVisible();
    await adminPage.getByTestId('machine-form-hostname').fill(createdHost);
    await adminPage.getByTestId('machine-form-ip').fill(createdIp);
    await adminPage.getByTestId('machine-form-grpc-port').fill('50051');
    await adminPage.getByTestId('machine-form-proxy-port').fill('3000');
    await adminPage.getByTestId('machine-form-max-instances').fill('25');

    const createReq = adminPage.waitForResponse(
      (res) => res.url().includes('/api/admin/machines') && res.request().method() === 'POST'
    );
    await adminPage.getByTestId('machine-form-submit').click();
    const createRes = await createReq;
    expect(createRes.status()).toBe(201);
    const createdJson = (await createRes.json()) as { data: { id: string } };
    const createdId = createdJson.data.id;

    // 新增后自动打开抽屉
    const drawer = adminPage.getByTestId('machine-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText(createdHost);

    // 2. 从抽屉进入编辑：验证五字段完整回填（特别是 maxInstances=25，不是 10）
    await drawer.getByTestId('machine-drawer-edit').click();
    await expect(adminPage.getByTestId('machine-form')).toBeVisible();
    await expect(adminPage.getByTestId('machine-form-hostname')).toHaveValue(createdHost);
    await expect(adminPage.getByTestId('machine-form-ip')).toHaveValue(createdIp);
    await expect(adminPage.getByTestId('machine-form-grpc-port')).toHaveValue('50051');
    await expect(adminPage.getByTestId('machine-form-proxy-port')).toHaveValue('3000');
    await expect(adminPage.getByTestId('machine-form-max-instances')).toHaveValue('25');

    await adminPage.getByTestId('machine-form-hostname').fill(renamedHost);
    const updateReq = adminPage.waitForResponse(
      (res) => res.url().includes(`/api/admin/machines/${createdId}`) && res.request().method() === 'PUT'
    );
    await adminPage.getByTestId('machine-form-submit').click();
    expect((await updateReq).status()).toBe(200);
    await expect(drawer).toContainText(renamedHost);

    // 3. 在抽屉里删除该测试机器
    await drawer.getByTestId('machine-drawer-delete').click();
    const confirmDelete = adminPage.getByTestId('machine-confirm-delete');
    await expect(confirmDelete).toBeVisible();
    await expect(adminPage.getByTestId('machine-confirm-delete-cancel')).toBeFocused();

    const deleteReq = adminPage.waitForResponse(
      (res) => res.url().includes(`/api/machines/${createdId}`) && res.request().method() === 'DELETE'
    );
    await adminPage.getByTestId('machine-confirm-delete-confirm').click();
    expect((await deleteReq).status()).toBe(200);
    await expect(drawer).toHaveCount(0);
    await expect(adminPage.locator(`[data-row-id="${createdId}"]`)).toHaveCount(0);
  });

  TEST('机器管理页浅色与深色模式 axe 可访问性零严重违规', async ({ adminPage, consoleBaseURL, seeded }) => {
    expect(seeded.machines.onlineId).toBeTruthy();
    await adminPage.goto(consoleUrl(consoleBaseURL, '/machines'));
    await expect(adminPage.getByTestId('machines-table')).toBeVisible();
    await waitForRouteSettled(adminPage);

    await applyTheme(adminPage, 'light');
    await expectNoAxeViolations(adminPage, 'machines-light');

    await applyTheme(adminPage, 'dark');
    await expectNoAxeViolations(adminPage, 'machines-dark');
  });
});
