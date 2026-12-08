import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const ROUTE_FILE = path.resolve(__dirname, '../../../../routes/admin-machine-api.routes.ts');

describe('admin-machine-api 响应 schema 收紧（B-04 七处改动之 1、7）', () => {
  const source = fs.readFileSync(ROUTE_FILE, 'utf-8');

  it('健康检查响应 schema 里不再声明 uptime（字段从来没人填，机器端 gRPC 状态里也没有）', () => {
    expect(source).not.toContain('uptime');
  });

  it('机器详情的 healthStatus 声明为四值枚举且必填', () => {
    expect(source).toContain("z.enum(['healthy', 'warning', 'offline', 'unknown'])");
    // 详情接口的 healthStatus 不再是 optional 的任意字符串
    expect(source).not.toContain('healthStatus: z.string().optional()');
  });

  it('三个按 ID 操作机器的路由都换成了字符串 ID 的参数 schema', () => {
    // 不再出现数字 ID 的解析；路径参数统一用 machineIdParamSchema
    expect(source).not.toContain('numericIdParamSchema');
    expect(source).toContain('machineIdParamSchema');
  });
});
