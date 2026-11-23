import { useCallback, useEffect, useState } from 'react';

// A resource key identifies organization + query. Ignore stale responses on navigation.
export function useRemote<T>(key: string, load: () => Promise<T>) {
  const [resource, setResource] = useState<{
    key: string;
    data: T | null;
    error: string;
    loading: boolean;
    revision: number;
  }>({ key, data: null, error: '', loading: true, revision: -1 });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    let cancelled = false;
    setResource((current) => ({
      key,
      data: current.key === key ? current.data : null,
      error: '',
      loading: true,
      revision: current.key === key ? current.revision : -1,
    }));
    void load()
      .then((value) => {
        if (!cancelled)
          setResource({
            key,
            data: value,
            error: '',
            loading: false,
            revision: version,
          });
      })
      .catch((error) => {
        if (!cancelled)
          setResource((current) => ({
            ...current,
            error: (error as Error).message,
            loading: false,
            revision: version,
          }));
      });
    return () => {
      cancelled = true;
    };
    // The key is the explicit request identity; callers include every query input.
  }, [key, version]);
  // Never expose a previous tenant/query's data, even before the effect runs.
  const current =
    resource.key === key
      ? resource
      : { data: null, error: '', loading: true, revision: -1 };
  return { ...current, reload };
}
