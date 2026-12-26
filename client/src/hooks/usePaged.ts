// src/hooks/usePaged.ts — paginated list with "load more", local edits and reload
import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';
import { toAppError, type AppError, type Result } from '@/lib/result';
import { withTimeout } from '@/lib/timeout';
import type { Page } from '@/api/entities';

/** Longer than this without an answer is shown as an error with a retry, not an endless spinner. */
const LIST_TIMEOUT_MS = 25_000; // the request itself is cancelled a little earlier (supabaseClient)

const timed = <T,>(work: Promise<Result<T>>): Promise<Result<T>> =>
  withTimeout(work, LIST_TIMEOUT_MS).catch((err) => ({ data: null, error: toAppError(err) }));

export function usePaged<T>(loader: (page: Page) => Promise<Result<T[]>>, deps: DependencyList, pageSize = 60) {
  const [items, setItems] = useState<T[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [moreError, setMoreError] = useState<AppError | null>(null);
  const loaderRef = useRef(loader);
  const requestId = useRef(0);
  const countRef = useRef(0);

  useEffect(() => {
    loaderRef.current = loader;
  });

  const loadFirst = useCallback(async () => {
    const id = ++requestId.current;
    const res = await timed(loaderRef.current({ limit: pageSize, offset: 0 }));
    if (id !== requestId.current) return;
    setMoreError(null);
    setError(res.error);
    setLoading(false);
    if (res.error) return; // keep showing what we have
    const rows = res.data;
    countRef.current = rows.length;
    setItems(rows);
    setHasMore(rows.length === pageSize);
  }, [pageSize]);

  useEffect(() => {
    // Another filter or group: never leave the previous one's photos under it.
    setItems([]);
    setHasMore(false);
    setLoading(true);
    void loadFirst();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const reload = useCallback(async () => {
    setLoading(true);
    await loadFirst();
  }, [loadFirst]);

  const loadMore = useCallback(async () => {
    const id = requestId.current;
    setLoadingMore(true);
    const res = await timed(loaderRef.current({ limit: pageSize, offset: countRef.current }));
    setLoadingMore(false);
    if (id !== requestId.current) return; // list was reset meanwhile
    setMoreError(res.error);
    if (res.error) return;
    countRef.current += res.data.length;
    setItems((prev) => [...prev, ...res.data]);
    setHasMore(res.data.length === pageSize);
  }, [pageSize]);

  /** Remove an item locally (e.g. after delete) without refetching. */
  const removeWhere = useCallback((pred: (item: T) => boolean) => {
    setItems((prev) => {
      const next = prev.filter((x) => !pred(x));
      countRef.current -= prev.length - next.length;
      return next;
    });
  }, []);

  /** Replace items in place (same position) without refetching the list. */
  const replaceWhere = useCallback((next: (item: T) => T | undefined) => {
    setItems((prev) => prev.map((x) => next(x) ?? x));
  }, []);

  return { items, hasMore, loading, loadingMore, error, moreError, reload, loadMore, removeWhere, replaceWhere };
}
