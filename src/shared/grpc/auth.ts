import * as grpc from '@grpc/grpc-js';
import { createHash, timingSafeEqual } from 'crypto';

/** gRPC 调用元数据里携带共享密钥的键名，所有客户端出站调用统一用它 */
export const GRPC_AUTH_METADATA_KEY = 'x-grpc-auth';
/** 低于这个长度的密钥不阻止启动，只告警：太短的密钥容易被暴力猜出 */
export const GRPC_AUTH_SECRET_MIN_LENGTH = 16;

/** 判断是否在调用处读取；返回 undefined 表示未配置鉴权（行为与加鉴权之前完全一致） */
/**
 * 时间安全比较：先各自 sha256 再 timingSafeEqual，比较耗时只与固定摘要长度有关，
 * 不会通过响应时间泄漏密钥长度或首个不同字符的位置。
 */
export function grpcAuthSecretMatches(provided: string | Buffer | undefined, expected: string): boolean {
  if (typeof provided !== 'string') return false;
  const providedDigest = createHash('sha256').update(provided).digest();
  const expectedDigest = createHash('sha256').update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * 把密钥追加到已有的 Metadata 上（不覆盖其它键，如 machine_id）；没传 Metadata 且配置了密钥时才新建。
 */
export function withGrpcAuthMetadata(metadata: grpc.Metadata | undefined, secret: string | undefined): grpc.Metadata {
  if (!secret) return metadata ?? new grpc.Metadata();
  const result = metadata ?? new grpc.Metadata();
  result.set(GRPC_AUTH_METADATA_KEY, secret);
  return result;
}

/**
 * 服务端拦截器工厂：未配置密钥时由调用方决定根本不挂这个拦截器，这里只处理"已配置"的情况。
 * 校验失败直接以 UNAUTHENTICATED 结束调用，handler 不会被触发；文案里不回显调用方传来的值。
 */
export function createGrpcAuthInterceptor(secret: string): grpc.ServerInterceptor {
  return (_methodDescriptor, call) => {
    const responder: grpc.Responder = {
      start: (next) => {
        const listener = new grpc.ServerListenerBuilder()
          .withOnReceiveMetadata((metadata, nextMetadata) => {
            const provided = metadata.get(GRPC_AUTH_METADATA_KEY)[0];
            if (!grpcAuthSecretMatches(provided, secret)) {
              call.sendStatus({
                code: grpc.status.UNAUTHENTICATED,
                details: 'gRPC 鉴权失败：缺少或错误的 x-grpc-auth 元数据',
              });
              return;
            }
            nextMetadata(metadata);
          })
          .build();
        next(listener);
      },
    };
    return new grpc.ServerInterceptingCall(call, responder);
  };
}

/** 拼成 ServerOptions.interceptors 要的数组：未配置密钥就是空数组，等于不挂任何拦截器 */
export function grpcServerInterceptors(secret: string | undefined): grpc.ServerInterceptor[] {
  return secret ? [createGrpcAuthInterceptor(secret)] : [];
}

export interface GrpcAuthStartupCheck {
  secret: string | undefined;
  isProduction: boolean;
}

/** 返回需要打出的告警文案（可能两条），没有问题返回空数组；只算文案不打日志，便于单测 */
export function grpcAuthStartupWarnings({ secret, isProduction }: GrpcAuthStartupCheck): string[] {
  const warnings: string[] = [];
  if (!secret) {
    if (isProduction) {
      warnings.push('NODE_ENV=production 但未配置 GRPC_AUTH_SECRET：gRPC 端口未启用鉴权，能连到该端口的任何人都能调用');
    }
    return warnings;
  }
  if (secret.length < GRPC_AUTH_SECRET_MIN_LENGTH) {
    warnings.push(
      `GRPC_AUTH_SECRET 长度不足 ${GRPC_AUTH_SECRET_MIN_LENGTH} 位，建议换用更长的随机密钥（如 openssl rand -base64 32）`
    );
  }
  return warnings;
}
