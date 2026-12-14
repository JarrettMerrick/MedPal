import { useSearchParams } from 'react-router-dom';
import { useCallback, useMemo } from 'react';

export function usePageParams(defaults: Record<string, string>) {
  const [searchParams, setSearchParams] = useSearchParams();

  const params = useMemo(() => {
    const result: Record<string, string> = {};
    for (const key of Object.keys(defaults)) {
      result[key] = searchParams.get(key) || defaults[key];
    }
    return result;
  }, [searchParams, defaults]);

  const setParam = useCallback(
    (key: string, value: string) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        if (value && value !== defaults[key]) {
          next.set(key, value);
        } else {
          next.delete(key); 
        }
        return next;
      }, { replace: true });
    },
    [setSearchParams, defaults],
  );

  const setParams = useCallback(
    (updates: Record<string, string>) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(updates)) {
          if (value && value !== defaults[key]) {
            next.set(key, value);
          } else {
            next.delete(key);
          }
        }
        return next;
      }, { replace: true });
    },
    [setSearchParams, defaults],
  );

  return { params, setParam, setParams };
}