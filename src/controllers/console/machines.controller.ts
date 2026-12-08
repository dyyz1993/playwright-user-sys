import { MachineModel } from '../../models/machine.model.js';

/** 新后台机器列表：只做编排，取数与推导都在 MachineModel（与详情同一个数据源） */
export async function getMachineList(query: { status?: 'online' | 'offline' | 'busy'; search?: string }) {
  const items = await MachineModel.getAdminList({
    status: query.status,
    // 空串按「不过滤」处理
    search: query.search || undefined,
  });
  return { items, total: items.length };
}
