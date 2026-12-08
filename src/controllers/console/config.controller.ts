import { env, isDemoEnabled } from '../../config/env.js';
import { MAX_FILE_SIZE } from '../../schemas/file.schema.js';
import { MAX_RECHARGE_AMOUNT } from '../../schemas/common.schema.js';
import { MAX_BATCH_SIZE } from '../../schemas/admin.schema.js';
import { MAX_SESSION_BATCH_SIZE } from '../../schemas/admin-api.schema.js';

/**
 * managerUrl：PUBLIC_MANAGER_URL 去掉 http:// / https:// 前缀后的 host[:port]
 * （现有代码都在它前面自己拼 ws:// / http://，所以这里不带协议）。
 * 未配置或包含 0.0.0.0（多半是把监听地址误配成了公共地址）时回 null，
 * 前端拿到 null 时改用当前站点的 host[:port] 拼连接地址。
 */
export function resolveManagerUrl(): string | null {
  const raw = env.PUBLIC_MANAGER_URL;
  if (!raw || raw.includes('0.0.0.0')) return null;
  return raw.replace(/^https?:\/\//, '');
}

/** GET /api/config 的数据：每次请求现算（env 的取值可能在运行时被测试改写），只含端口与开关 */
export function getConsoleConfig() {
  return {
    managerUrl: resolveManagerUrl(),
    grpcPort: env.GRPC_PORT,
    proxyPort: env.PROXY_PORT,
    demo: {
      enabled: isDemoEnabled(),
      idleTimeoutSeconds: env.DEMO_IDLE_TIMEOUT,
    },
    limits: {
      maxUploadBytes: MAX_FILE_SIZE,
      maxRechargeAmount: MAX_RECHARGE_AMOUNT,
      maxBatchUsers: MAX_BATCH_SIZE,
      maxSessionBatch: MAX_SESSION_BATCH_SIZE,
    },
  };
}
