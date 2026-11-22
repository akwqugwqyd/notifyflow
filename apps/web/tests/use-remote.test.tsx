import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useRemote } from '../src/use-remote';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

it('keeps same-resource data during refresh and failure, with a stable reload callback', async () => {
  let request = deferred<string>();
  const hook = renderHook(() =>
    useRemote('organization-a', () => request.promise),
  );
  await act(async () => request.resolve('existing record'));
  expect(hook.result.current.data).toBe('existing record');
  const reload = hook.result.current.reload;
  request = deferred<string>();
  act(reload);
  expect(hook.result.current.loading).toBe(true);
  expect(hook.result.current.data).toBe('existing record');
  expect(hook.result.current.reload).toBe(reload);
  await act(async () => request.reject(new Error('Offline')));
  expect(hook.result.current.data).toBe('existing record');
  expect(hook.result.current.error).toBe('Offline');
  request = deferred<string>();
  act(reload);
  await act(async () => request.resolve('updated record'));
  expect(hook.result.current.data).toBe('updated record');
  expect(hook.result.current.error).toBe('');
});

it('hides old organization/query data immediately and ignores late responses', async () => {
  const first = deferred<string>();
  const second = deferred<string>();
  const third = deferred<string>();
  const seen: (string | null)[] = [];
  const hook = renderHook(
    ({ resourceKey }) => {
      const result = useRemote(resourceKey, () =>
        resourceKey === 'a'
          ? first.promise
          : resourceKey === 'b'
            ? second.promise
            : third.promise,
      );
      seen.push(result.data);
      return result;
    },
    { initialProps: { resourceKey: 'a' } },
  );
  await act(async () => first.resolve('tenant-a'));
  seen.length = 0;
  hook.rerender({ resourceKey: 'b' });
  expect(seen.every((value) => value === null)).toBe(true);
  hook.rerender({ resourceKey: 'c' });
  await act(async () => second.resolve('late-tenant-b'));
  expect(hook.result.current.data).toBeNull();
  await act(async () => third.resolve('tenant-c'));
  await waitFor(() => expect(hook.result.current.data).toBe('tenant-c'));
});
