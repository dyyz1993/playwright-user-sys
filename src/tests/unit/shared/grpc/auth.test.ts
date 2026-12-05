import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import path from 'path';
import fs from 'fs';
import {
  GRPC_AUTH_METADATA_KEY,
  createGrpcAuthInterceptor,
  grpcAuthSecretMatches,
  grpcAuthStartupWarnings,
  grpcServerInterceptors,
  withGrpcAuthMetadata,
} from '../../../../shared/grpc/auth.js';

/**
 * gRPC 共享密钥鉴权（src/shared/grpc/auth.ts）
 * 拦截器用真实 grpc.Server + 真实客户端验证，不靠 mock：拦截器挂错位置在 mock 里看不出来。
 */

const SECRET = 'unit-test-grpc-secret-0123456789';

type StatusClient = {
  GetMachineStatus: (
    request: { machine_id: string },
    metadata: grpc.Metadata | null,
    callback: (err: grpc.ServiceError | null, response?: { machine_id: string; online: boolean }) => void
  ) => void;
};

function loadProto() {
  const protoPath = path.resolve(__dirname, '../../../../shared/protos/machine_service.proto');
  const packageDefinition = protoLoader.loadSync(protoPath, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true,
  });
  const pkg = grpc.loadPackageDefinition(packageDefinition).machine as unknown as {
    MachineService: {
      service: grpc.ServiceDefinition;
      new (address: string, credentials: grpc.ChannelCredentials): StatusClient;
    };
  };
  return pkg.MachineService;
}

/** 起一个真实的 gRPC 服务端（回环地址 + 随机端口），返回地址和关闭函数 */
async function startServer(interceptors: grpc.ServerInterceptor[], handlerCalls: string[] = []) {
  const server = new grpc.Server({ interceptors });
  const proto = loadProto();
  server.addService(proto.service, {
    GetMachineStatus: (
      call: grpc.ServerUnaryCall<{ machine_id: string }, unknown>,
      callback: grpc.sendUnaryData<{ machine_id: string; online: boolean }>
    ) => {
      handlerCalls.push(call.request.machine_id);
      callback(null, { machine_id: call.request.machine_id, online: true });
    },
  });
  const port = await new Promise<number | string | undefined>((resolve, reject) => {
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (err, boundPort) =>
      err ? reject(err) : resolve(boundPort)
    );
  });
  return {
    address: `127.0.0.1:${port}`,
    client: () => new proto(`127.0.0.1:${port}`, grpc.credentials.createInsecure()),
    close: () =>
      new Promise<void>((resolve) => {
        server.tryShutdown(() => resolve());
      }),
  };
}

/** grpc-js 的客户端不接受 metadata=null（会被当成 CallOptions），不带密钥时传空 Metadata */
function callStatus(client: StatusClient, metadata: grpc.Metadata = new grpc.Metadata()) {
  return new Promise<{ code?: grpc.status; details: string; online?: boolean }>((resolve) => {
    client.GetMachineStatus({ machine_id: 'machine-auth-test' }, metadata, (err, response) => {
      if (err) {
        resolve({ code: err.code, details: err.details });
        return;
      }
      resolve({ details: '', online: response?.online });
    });
  });
}

describe('gRPC auth interceptor（真实 server + 真实 client）', () => {
  let noAuth: Awaited<ReturnType<typeof startServer>>;
  let withAuth: Awaited<ReturnType<typeof startServer>>;
  const noAuthCalls: string[] = [];
  const withAuthCalls: string[] = [];

  beforeAll(async () => {
    noAuth = await startServer(grpcServerInterceptors(undefined), noAuthCalls);
    withAuth = await startServer(grpcServerInterceptors(SECRET), withAuthCalls);
  });

  afterAll(async () => {
    await noAuth.close();
    await withAuth.close();
  });

  it('未配置密钥：不带元数据也能通', async () => {
    const result = await callStatus(noAuth.client());
    expect(result.online).toBe(true);
    expect(noAuthCalls).toHaveLength(1);
  });

  it('未配置密钥：grpcServerInterceptors 不挂任何拦截器', () => {
    expect(grpcServerInterceptors(undefined)).toEqual([]);
    expect(grpcServerInterceptors(SECRET)).toHaveLength(1);
  });

  it('配置密钥后：不带元数据 → UNAUTHENTICATED，且 handler 没被触发', async () => {
    const result = await callStatus(withAuth.client());
    expect(result.code).toBe(grpc.status.UNAUTHENTICATED);
    expect(withAuthCalls).toHaveLength(0);
  });

  it('配置密钥后：带错密钥 → UNAUTHENTICATED，错误文案不回显传来的值', async () => {
    const metadata = new grpc.Metadata();
    metadata.set(GRPC_AUTH_METADATA_KEY, 'wrong-secret-value-0123456789');
    const result = await callStatus(withAuth.client(), metadata);
    expect(result.code).toBe(grpc.status.UNAUTHENTICATED);
    expect(result.details).not.toContain('wrong-secret-value');
    expect(result.details).not.toContain(SECRET);
    expect(withAuthCalls).toHaveLength(0);
  });

  it('配置密钥后：带正确密钥 → 通过', async () => {
    const metadata = new grpc.Metadata();
    metadata.set(GRPC_AUTH_METADATA_KEY, SECRET);
    const result = await callStatus(withAuth.client(), metadata);
    expect(result.details).toBe('');
    expect(result.online).toBe(true);
    expect(withAuthCalls).toEqual(['machine-auth-test']);
  });

  it('创建出来的就是 grpc.ServerInterceptor（能被真实 Server 接受）', () => {
    const interceptor = createGrpcAuthInterceptor(SECRET);
    expect(typeof interceptor).toBe('function');
  });
});

describe('grpcAuthSecretMatches', () => {
  it('相同即匹配，不同 / 缺失 / 非字符串都不匹配', () => {
    expect(grpcAuthSecretMatches(SECRET, SECRET)).toBe(true);
    expect(grpcAuthSecretMatches(`${SECRET}x`, SECRET)).toBe(false);
    expect(grpcAuthSecretMatches(undefined, SECRET)).toBe(false);
    expect(grpcAuthSecretMatches(Buffer.from(SECRET), SECRET)).toBe(false);
  });
});

describe('withGrpcAuthMetadata', () => {
  it('未配置密钥：返回传入的同一个 Metadata（不新建、不写入）', () => {
    const metadata = new grpc.Metadata();
    metadata.set('machine_id', 'machine-1');
    expect(withGrpcAuthMetadata(metadata, undefined)).toBe(metadata);
    expect(withGrpcAuthMetadata(undefined, undefined).get(GRPC_AUTH_METADATA_KEY)).toEqual([]);
  });

  it('配置密钥：在原有 Metadata 上追加，machine_id 还在', () => {
    const metadata = new grpc.Metadata();
    metadata.set('machine_id', 'machine-1');
    const result = withGrpcAuthMetadata(metadata, SECRET);
    expect(result).toBe(metadata);
    expect(result.get('machine_id')).toEqual(['machine-1']);
    expect(result.get(GRPC_AUTH_METADATA_KEY)).toEqual([SECRET]);
  });

  it('配置密钥：没传 Metadata 时新建并写入', () => {
    const result = withGrpcAuthMetadata(undefined, SECRET);
    expect(result.get(GRPC_AUTH_METADATA_KEY)).toEqual([SECRET]);
  });
});

describe('grpcAuthStartupWarnings', () => {
  it('生产 + 未配置 → 告警未启用鉴权', () => {
    const warnings = grpcAuthStartupWarnings({ secret: undefined, isProduction: true });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('GRPC_AUTH_SECRET');
  });

  it('非生产 + 未配置 → 不告警', () => {
    expect(grpcAuthStartupWarnings({ secret: undefined, isProduction: false })).toEqual([]);
  });

  it('密钥不足 16 位 → 告警长度（不论环境）', () => {
    expect(grpcAuthStartupWarnings({ secret: 'short-secret', isProduction: false })).toEqual([
      expect.stringContaining('长度不足 16'),
    ]);
    expect(grpcAuthStartupWarnings({ secret: 'short-secret', isProduction: true })).toEqual([
      expect.stringContaining('长度不足 16'),
    ]);
  });

  it('密钥够长 → 不告警', () => {
    expect(grpcAuthStartupWarnings({ secret: SECRET, isProduction: true })).toEqual([]);
  });
});

describe('两端的 gRPC 服务端都把拦截器挂上了', () => {
  const read = (relPath: string) => fs.readFileSync(path.resolve(__dirname, `../../../../../${relPath}`), 'utf-8');

  it.each([['src/services/machine-grpc/index.ts'], ['src/machine/grpc/index.ts']])(
    '%s 用 grpcServerInterceptors(authSecret) 构造 Server',
    (relPath) => {
      const content = read(relPath);
      expect(content).toMatch(/new grpc\.Server\(\{\s*interceptors: grpcServerInterceptors\(authSecret\)\s*\}\)/);
      expect(content).toContain('grpcAuthStartupWarnings(');
    }
  );
});
