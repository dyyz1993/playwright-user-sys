import path from 'path';

/**
 * 解析模板目录（src/views）的绝对路径。
 *
 * 模板不参与编译：源码布局下在 <root>/src/views，打进镜像后在 /app/src/views（见 docker/manager/Dockerfile.prod）；
 * 而调用方模块的 __dirname 会从 <root>/src/<dir> 变成 /app/dist/<dir>。
 * 所以不能取「模块目录的上一级」，要取「模块目录上两级的 src/views」——与 plugins/index.ts 注册视图引擎时的算法一致。
 *
 * @param moduleDir 调用方模块的 __dirname（源码布局：<root>/src/<dir>；产物布局：<root>/dist/<dir>）
 */
export function resolveViewsDir(moduleDir: string): string {
  return path.join(moduleDir, '..', '..', 'src', 'views');
}
