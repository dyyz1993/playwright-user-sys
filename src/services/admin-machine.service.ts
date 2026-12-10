import { MachineModel } from '../models/machine.model.js';
import { OperationLogModel } from '../models/operation-log.model.js';
import { v4 as uuidv4 } from 'uuid';
import { logger } from '@shared/utils/logger.js';
import { connectionManager } from './machine-grpc/index.js';

export async function addMachine(
  body: {
    hostname: string;
    ip: string;
    grpcPort?: number;
    proxyPort?: number;
    maxInstances?: number;
    schedulingTier?: 'primary' | 'overflow' | 'fallback';
  },
  adminId: number
) {
  const existingMachines = await MachineModel.getAll();
  const ipExists = existingMachines.some((m) => m.ip === body.ip);
  if (ipExists) {
    throw new Error('该IP地址的机器已存在');
  }

  const machineId = uuidv4();

  const machineData = {
    id: machineId,
    hostname: body.hostname,
    ip: body.ip,
    grpcPort: body.grpcPort,
    proxyPort: body.proxyPort,
    maxInstances: body.maxInstances || 10,
    instanceCount: 0,
    // 管理员手动添加的机器还没有机器端连上来：初始 offline（机器端自注册仍走 register 的 online 默认值）
    status: 'offline' as const,
    // 管理员设置的初始档位；之后机器端重新注册不会覆盖它
    schedulingTier: body.schedulingTier,
  };

  const machine = await MachineModel.register(machineData);
  if (!machine) {
    throw new Error('创建机器失败');
  }

  try {
    await OperationLogModel.create({
      admin_id: adminId,
      action: '添加机器',
      details: {
        hostname: body.hostname,
        ip: body.ip,
        grpcPort: body.grpcPort,
        proxyPort: body.proxyPort,
      },
    });
  } catch (err: unknown) {
    logger.warn('记录操作日志失败:', err);
  }

  return machine;
}

export async function batchRestartMachines(
  machineIds: string[],
  adminId: number
): Promise<{ restarted: string[]; failed: Array<{ machineId: string; error: string }> }> {
  const restarted: string[] = [];
  const failed: Array<{ machineId: string; error: string }> = [];

  for (const machineId of machineIds) {
    try {
      const machine = await MachineModel.findById(machineId);
      if (!machine) {
        failed.push({ machineId, error: '机器不存在' });
        continue;
      }

      if (!connectionManager.isConnected(machineId)) {
        failed.push({ machineId, error: '机器未连接，无法发送重启命令' });
        continue;
      }

      connectionManager.sendRestartCommand(machineId);

      await MachineModel.update(machineId, { status: 'offline' });

      restarted.push(machineId);

      try {
        await OperationLogModel.create({
          admin_id: adminId,
          action: '批量重启机器',
          details: { hostname: machine.hostname },
        });
      } catch (err: unknown) {
        logger.warn('记录操作日志失败:', err);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '重启失败';
      failed.push({ machineId, error: message });
    }
  }

  return { restarted, failed };
}

export async function getMachineDetail(machineId: string) {
  return MachineModel.getDetailById(machineId);
}

export async function updateMachineConfig(
  machineId: string,
  body: {
    hostname?: string;
    ip?: string;
    grpcPort?: number;
    proxyPort?: number;
    maxInstances?: number;
    schedulingTier?: 'primary' | 'overflow' | 'fallback';
  },
  adminId: number
) {
  const existingMachine = await MachineModel.findById(machineId);
  if (!existingMachine) {
    throw new Error('机器不存在');
  }

  const updatedMachine = await MachineModel.update(machineId, body);
  if (!updatedMachine) {
    throw new Error('更新机器失败');
  }

  try {
    await OperationLogModel.create({
      admin_id: adminId,
      action: '更新机器配置',
      details: {
        hostname: body.hostname,
        ip: body.ip,
        maxInstances: body.maxInstances,
        // 档位改动要能从审计日志里看出改前改后（机器类型不在更新范围：机器自报为准）
        schedulingTier: {
          before: existingMachine.schedulingTier,
          after: updatedMachine.schedulingTier,
          changed:
            body.schedulingTier !== undefined && existingMachine.schedulingTier !== updatedMachine.schedulingTier,
        },
      },
    });
  } catch (err: unknown) {
    logger.warn('记录操作日志失败:', err);
  }

  return updatedMachine;
}

export async function healthCheckMachine(machineId: string) {
  return MachineModel.healthCheck(machineId);
}

export async function batchHealthCheck(machineIds: string[]) {
  return MachineModel.batchHealthCheck(machineIds);
}
