import { z } from 'zod';

/** 视口边长上限：挡住离谱的窗口尺寸，免得把机器内存吃光 */
export const MAX_VIEWPORT_EDGE = 10000;

/** REST / gRPC 入口的视口参数（manager 与 machine 两侧共用同一份定义） */
export const requestViewportSchema = z.object({
  width: z.number().int().positive().max(MAX_VIEWPORT_EDGE),
  height: z.number().int().positive().max(MAX_VIEWPORT_EDGE),
});
