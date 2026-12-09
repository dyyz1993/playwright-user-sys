# 管理台端到端测试数据管理

管理台端到端（`admin-ui/tests/e2e/`）打真后端，但**不直连数据库**：造数走管理端只在 E2E 环境
注册的 `/api/admin/test/*` 接口（管理端需以 `ENABLE_E2E_TEST_ROUTES=true` 启动）。
工具都在 `admin-ui/tests/e2e/seed.ts` 与 `monitor-guard.ts`，一般通过 fixtures 直接使用。

## 三种取数方式

| 方式 | 适用 | 清理 |
|------|------|------|
| `seeded` fixture | 页面渲染、列表、筛选等静态数据场景 | fixture finally 里按前缀自动清 |
| `guard` fixture（`freshLive` / `fresh`） | 依赖在线机器 / 活跃会话的断言段 | 每次调用前清旧数据，finally 里 `guard.cleanup()` |
| 自造数据（`seed(api, data)`） | 需要定制字段时 | 自己在 finally 里 `clearSeeded(api, prefix)` |

## 1. seeded：默认数据集（首选）

```typescript
TEST('用户列表渲染造数用户', async ({ adminPage, consoleBaseURL, seeded }) => {
  await adminPage.goto(consoleUrl(consoleBaseURL, '/users'));
  const row = visibleRow(adminPage, String(seeded.users.activePrimary.id));
  await expect(row).toContainText(seeded.users.activePrimary.username);
});
```

默认数据集（前缀 `e2e_`，见 `seedDefaultDataset`）：6 个普通用户（含已停用、0 积分、
中文名、含 `<b>&"` 特殊字符）+ 3 台机器 + 六种状态会话。关键字段：

```typescript
seeded.prefix                        // 本数据集前缀（拼唯一用户名用）
seeded.users.activePrimary           // { id, username, password, email }
seeded.users.inactiveUser            // 已停用用户（登录被拒）
seeded.users.specialCharUser         // XSS 转义验证用
seeded.machines.onlineId / offlineId // 在线 / 离线机器
seeded.sessions.createdId / errorId  // 各状态会话
```

注意：`seeded` 里的在线机器和活跃会话是「活数据」，会被后端定时巡检改写——依赖它们的断言
不要直接用 `seeded`，见第 3 节。

## 2. 自造数据：seed / clearSeeded

```typescript
import { clearSeeded, loginAsAdmin, seed } from './seed';

const PREFIX = `e2e_my_`;

const api = await playwright.request.newContext({ baseURL: origin });
await loginAsAdmin(api, { username: USERNAME, password: PASSWORD }); // Cookie 种到请求上下文
await clearSeeded(api, PREFIX);                                      // 先清同前缀旧数据

// result.users / result.machines / ... 按入参顺序返回新建数据的 id，
// 要建关联数据（如会话挂用户）就分两次调用，拿第一次返回的 id：
const created = await seed(api, {
  users: [{ username: `${PREFIX}alice`, password: 'E2eUserPass123', role: 'user', status: 'active', credits: 500 }],
});
await seed(api, {
  sessions: [{ user_id: created.users[0], status: 'completed' }],
});

// finally：
await clearSeeded(api, PREFIX).catch(() => {});
await api.dispose();
```

一般不必手写这段——fixtures 的 `seeded` / `guard` 已经包好了。

## 3. 活数据必须走 guard：巡检护栏

后端有一组定时巡检会改写造出来的「在线机器 / 活跃会话」（机器是假的，没有真实 gRPC 连接）：

- 点数巡检每 5 秒一轮：无真实连接机器上的 created/connected 会话被结算成 error
  （实测造数后 3.6～5.0 秒内必被结算）；
- 机器巡检每 30 秒一轮、每 10 轮强制核对：库里在线但无连接的机器被标成离线。

`guard`（`monitor-guard.ts`）用「探针刻度对齐 + 90 秒重连窗口」把断言段放进安全期：

```typescript
TEST('依赖在线机器与活跃会话的页面', async ({ adminPage, consoleBaseURL, guard }) => {
  await adminPage.goto(consoleUrl(consoleBaseURL, '/dashboard'));
  // freshLive：现造「1 个普通用户 + 3 台机器 + 六种状态 8 条会话」，断言段在安全窗口内执行
  await guard.freshLive(async (live) => {
    await expect(adminPage.getByTestId('stat-active-sessions')).toBeVisible();
    await expect(visibleRow(adminPage, live.sessions.createdId)).toBeVisible();
  });
});
```

- `guard.fresh(prefix => 自己的造数函数, async (data) => { ... })`：自定义数据也享受同样的安全窗口；
- 每次调用都会先清掉本前缀旧数据，各用例、各断言段互不影响。

## 通用原则（不变）

1. **自包含**：不依赖库里已有数据，空库也要能跑；
2. **前缀唯一**：同一份造数用统一前缀（`e2e_` / `guard` 内部生成的 `e2e_mg_<序号><毫秒戳>_`），
   清理按前缀删，不误伤别人的数据；
3. **用完即清**：fixtures 已兜底；自造数据必须在 finally 里清理，不留「上一轮跑剩下的」；
4. **密码不进代码**：管理员密码走 `ADMIN_E2E_PASSWORD` 环境变量（fixtures 为空会直接报错）；
   造数用户的密码用 `seed.ts` 里现成的 `E2eUserPass123` 风格测试值即可。
