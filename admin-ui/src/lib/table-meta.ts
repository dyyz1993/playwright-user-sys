import type { ColumnMeta, RowData } from '@tanstack/react-table';

// TanStack Table 官方的类型增强写法：让列定义里可以写 meta
declare module '@tanstack/react-table' {
  interface ColumnMeta<TData extends RowData, TValue = unknown> {
    /** 表头文字 */
    title?: string;
    /** 单元格对齐 */
    align?: 'left' | 'right' | 'center';
    /** 该列单元格的样式类 */
    className?: string;
  }
}

export type { ColumnMeta };
