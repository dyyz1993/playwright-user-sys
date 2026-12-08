import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** 把从根开始的相对地址（接口返回的 `/uploads/…`、`/screenshots/…`）变成当前站点的绝对地址。全项目唯一读 window.location 的地方 */
export function absoluteUrl(path: string): string {
  return new URL(path, window.location.origin).href;
}
