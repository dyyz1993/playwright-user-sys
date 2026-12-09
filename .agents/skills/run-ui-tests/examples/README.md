# 管理台测试示例（examples）

本目录提供可直接复制的管理台测试模板。旧 EJS 后台的 `tests/ui/` 模板已随 F-13 切换废弃。

## 模板

### 管理台端到端模板

**File**: `basic-ui-test.template.ts`

复制到 `admin-ui/tests/e2e/my-feature.spec.ts` 后改造：
- 从 `./fixtures` 导入 `TEST`（扩展过的 test）与 `expect`、`consoleUrl` 等 helper；
- 用 `seeded` fixture 拿默认数据集（用例结束自动清理）；
- 用 `waitForApi` 等真实接口响应，用 `visibleRow` 定位列表行；
- 断言优先 `getByTestId`（前端统一 `data-testid`）与 URL 同步断言。

```bash
cp .agents/skills/run-ui-tests/examples/basic-ui-test.template.ts admin-ui/tests/e2e/my-feature.spec.ts
# 编辑后运行（在仓库根）：
ADMIN_E2E_BASE_URL=http://localhost:3000 ADMIN_E2E_PASSWORD=<管理员密码> \
  pnpm --dir admin-ui exec playwright test tests/e2e/my-feature.spec.ts
```

## 完整范例

管理台端到端的真实用例都在 `admin-ui/tests/e2e/`（12 份 spec：auth、dashboard、users、sessions、machines、credits、logs、files、storage、profile、playground、visual），组件测试在与源码同目录的 `__tests__/` 下（渲染入口 `admin-ui/src/test/render.tsx` 的 `renderWithApp`）。写新测试前先读一份最接近的现有 spec。

## seeded 数据集速查

`seeded` fixture（`admin-ui/tests/e2e/seed.ts` 的 `seedDefaultDataset`，前缀 `e2e_`）：

```typescript
seeded.prefix                          // 本数据集的前缀
seeded.users.activePrimary             // 普通用户（有 id/username/password/email）
seeded.users.inactiveUser              // 已停用用户（登录被拒、不能登录）
seeded.users.specialCharUser           // 含 <b>&" 的特殊字符用户（XSS 转义验证）
seeded.users.zeroCreditsUser           // 0 积分用户
seeded.machines.onlineId / offlineId   // 在线 / 离线机器 id
seeded.sessions.createdId / errorId    // 各状态会话 id
```

依赖「在线机器 / 活跃会话」的断言不要直接用 `seeded`：后端定时巡检会改写这些数据，
把断言段包进 `guard.freshLive(async (live) => { ... })`（见 `monitor-guard.ts` 与
[../references/test-data-management.md](../references/test-data-management.md)）。

## 断言示例

```typescript
// 数量断言用具体数值
expect(await rows.count()).toBeGreaterThanOrEqual(6);

// 状态/文本断言
await expect(row).toContainText(seeded.users.activePrimary.username);
await expect(page.getByTestId('login-error')).toContainText('用户名或密码错误');

// URL 同步断言
await expect(page).toHaveURL(/status=inactive/);
await expect(page).toHaveURL(/\/403$/);

// 接口断言
const res = await waitForApi(page, '/api/admin/users', hasMethod('POST'));
expect(res.status()).toBe(201);
```
