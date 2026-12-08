import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { z } from 'zod';

/**
 * 把 URL 查询参数当作列表页状态的唯一来源。
 * 约定：
 * - schema 的每个字段都带 .catch(默认值)，参数非法时回落而不是报错；回落值必须是这个字段的合法输出
 *   （枚举要么回落到枚举里的值，要么先 .optional() 再回落到 undefined，不能用空字符串）。
 * - 这个 hook 只读写 schema 里声明的键；地址栏里别的查询参数（例如详情抽屉的 user=<id>）原样保留。
 * - 等于默认值的字段不出现在地址栏里。
 */
export function useListState<S extends z.ZodObject<z.ZodRawShape>>(schema: S) {
  type ListState = z.infer<S>;

  const [searchParams, setSearchParams] = useSearchParams();
  const declared = useMemo(() => Object.keys(schema.shape), [schema]);
  const defaults = useMemo(() => schema.parse({}), [schema]);
  const state = schema.parse(Object.fromEntries(searchParams));

  /** 一份新的 URLSearchParams，只保留不属于本 schema 的参数（例如抽屉的 user=<id>） */
  const keepOthers = useCallback(
    (prev: URLSearchParams): URLSearchParams => {
      const kept = new URLSearchParams();
      for (const [key, value] of prev) {
        if (!declared.includes(key)) kept.append(key, value);
      }
      return kept;
    },
    [declared]
  );

  const set = useCallback(
    (patch: Partial<ListState>) => {
      setSearchParams(
        (prev) => {
          const next = { ...schema.parse(Object.fromEntries(prev)), ...patch } as Record<string, unknown>;
          const merged = keepOthers(prev);
          for (const [key, value] of Object.entries(next)) {
            if (value === defaults[key as keyof ListState & string]) continue;
            if (value === '' || value === undefined || value === null) continue;
            merged.set(key, String(value));
          }
          return merged;
        },
        { replace: true }
      );
    },
    [schema, defaults, keepOthers, setSearchParams]
  );

  /** 只把 schema 里声明的键恢复成默认值（从地址栏里删掉）；别的查询参数不动 */
  const reset = useCallback(() => setSearchParams(keepOthers, { replace: true }), [keepOthers, setSearchParams]);

  return [state, set, reset] as const;
}
