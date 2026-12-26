// src/components/SelectionBar.tsx — bottom action bar while photos are selected.
// Sits where the thumb is on a phone and covers the bottom nav while active.
import { CheckCheck, FileArchive, X } from 'lucide-react';
import SaveButton from '@/components/SaveButton';
import { DownloadDialog } from '@/components/DownloadPhotosButton';
import { useDownloadDialog } from '@/hooks/useDownloadDialog';
import type { Selection } from '@/hooks/useSelection';
import { useBackHandler } from '@/hooks/useBackHandler';
import type { DownloadablePhoto } from '@/lib/download';
import { useI18n } from '@/i18n/I18nProvider';
import { isNativeApp } from '@/lib/native';

export default function SelectionBar<T extends DownloadablePhoto>({
  selection,
  visible,
  zipName,
}: {
  selection: Selection<T>;
  /** Everything currently loaded in the grid ("select all" adds these). */
  visible: T[];
  zipName: string;
}) {
  const { t } = useI18n();
  const dialog = useDownloadDialog(zipName);
  useBackHandler(selection.selecting, selection.clear);
  if (!selection.selecting) return null;
  const allSelected = visible.length > 0 && visible.every((p) => selection.selected.has(p.id));

  return (
    <>
      <div
        role="toolbar"
        aria-label={t.select.toolbar}
        className="fixed inset-x-0 bottom-0 z-50 border-t border-slate-200 bg-white/95 px-3 pt-2 shadow-[0_-4px_16px_rgba(0,0,0,0.08)] backdrop-blur md:start-64 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      >
        <div className="mx-auto flex max-w-6xl items-center gap-1 sm:gap-2">
          <button
            onClick={selection.clear}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100"
            aria-label={t.select.cancel}
          >
            <X size={22} />
          </button>
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-800">{t.select.count(selection.count)}</span>
          <button
            onClick={() => (allSelected ? selection.clear() : selection.selectAll(visible))}
            aria-label={allSelected ? t.select.none : t.select.all}
            className="flex h-12 min-w-12 shrink-0 items-center justify-center gap-1.5 rounded-full text-sm font-medium text-slate-700 hover:bg-slate-100 sm:px-3"
          >
            <CheckCheck size={20} /> <span className="hidden sm:inline">{allSelected ? t.select.none : t.select.all}</span>
          </button>
          {/* The app's WebView can't download files. */}
          {!isNativeApp && (
            <button
              disabled={selection.count === 0}
              onClick={() => void dialog.open(async () => ({ data: selection.items, error: null }))}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-slate-700 hover:bg-slate-100 disabled:text-slate-300"
              aria-label={t.select.zip}
              title={t.select.zip}
            >
              <FileArchive size={20} />
            </button>
          )}
          <SaveButton photos={selection.items} className="h-12 shrink-0 rounded-full px-4" />
        </div>
      </div>
      <DownloadDialog dialog={dialog} />
    </>
  );
}
