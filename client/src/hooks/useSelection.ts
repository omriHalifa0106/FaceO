// src/hooks/useSelection.ts — multi-select state for photo grids
import { useCallback, useState } from 'react';

export function useSelection<T extends { id: string }>() {
  const [selecting, setSelecting] = useState(false);
  // Keep the items themselves (not just ids): the selection can outlive a list reload.
  const [selected, setSelected] = useState<ReadonlyMap<string, T>>(new Map());

  const toggle = useCallback((item: T) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.set(item.id, item);
      return next;
    });
  }, []);

  /** Enter selection mode, optionally with a first item (long-press). */
  const start = useCallback((item?: T) => {
    setSelecting(true);
    if (item) setSelected((prev) => new Map(prev).set(item.id, item));
  }, []);

  const selectAll = useCallback((items: T[]) => {
    setSelected((prev) => {
      const next = new Map(prev);
      for (const item of items) next.set(item.id, item);
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    setSelecting(false);
    setSelected(new Map());
  }, []);

  return { selecting, selected, count: selected.size, items: [...selected.values()], toggle, start, selectAll, clear };
}

export type Selection<T extends { id: string }> = ReturnType<typeof useSelection<T>>;
