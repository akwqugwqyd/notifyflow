import { useEffect, useState } from 'react';

// A resource key identifies organization + query. Ignore stale responses on navigation.
export function useRemote<T>(key: string, load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setData(null);
    void load()
      .then((value) => {
        if (!cancelled) setData(value);
      })
      .catch((error) => {
        if (!cancelled) setError((error as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // The key is the explicit request identity; callers include every query input.
  }, [key, version]);
  return {
    data,
    error,
    loading,
    reload: () => setVersion((value) => value + 1),
  };
}
