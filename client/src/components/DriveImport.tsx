// src/components/DriveImport.tsx — paste a shared Google Drive link, see what's
// in it, then hand the new photos to the upload panel as lazy sources.
import { useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, FolderOpen, Info } from 'lucide-react';
import { Photo as PhotoApi } from '@/api/entities';
import { driveSourceRef, driveUploadSources, listDriveImages, parseDriveLink, type DriveImage, type DriveListing } from '@/lib/googleDrive';
import { toAppError } from '@/lib/result';
import type { UploadSource } from '@/lib/storage';
import { Button, Field, Input } from '@/components/ui';
import type { UUID } from '@/types';
import { useI18n } from '@/i18n/I18nProvider';

interface Found {
  listing: DriveListing;
  fresh: DriveImage[];
  already: number;
}

export default function DriveImport({
  groupId,
  disabled,
  onImport,
}: {
  groupId: UUID;
  /** True while an upload/import is running. */
  disabled: boolean;
  onImport: (sources: UploadSource[]) => void;
}) {
  const { t, translateError } = useI18n();
  const [link, setLink] = useState('');
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const search = async (e: FormEvent) => {
    e.preventDefault();
    if (searching) return;
    const parsed = parseDriveLink(link);
    if (!parsed) {
      setError(t.drive.badLink);
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setSearching(true);
    setProgress(0);
    setError(null);
    setFound(null);
    try {
      const listing = await listDriveImages(parsed, { signal: controller.signal, onProgress: setProgress });
      const known = await PhotoApi.existingSourceRefs(groupId, listing.images.map((i) => driveSourceRef(i.id)));
      if (known.error) throw known.error;
      const fresh = listing.images.filter((i) => !known.data.has(driveSourceRef(i.id)));
      setFound({ listing, fresh, already: listing.images.length - fresh.length });
    } catch (err) {
      if (!controller.signal.aborted) setError(translateError(toAppError(err).message));
    } finally {
      setSearching(false);
      abortRef.current = null;
    }
  };

  const reset = () => {
    setFound(null);
    setError(null);
    setLink('');
  };

  if (found) {
    const { listing, fresh, already } = found;
    return (
      <div className="space-y-3 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
        <p className="flex items-start gap-2 font-semibold text-slate-800">
          <FolderOpen size={18} className="mt-0.5 shrink-0 text-teal-700" />
          <span className="min-w-0 break-words">{t.drive.found(fresh.length, listing.name)}</span>
        </p>
        <ul className="space-y-1 text-xs text-slate-500">
          {already > 0 && <li>{t.drive.alreadyImported(already)}</li>}
          {listing.unsupported > 0 && <li>{t.drive.unsupported(listing.unsupported)}</li>}
          {listing.tooLarge > 0 && <li>{t.drive.tooLarge(listing.tooLarge)}</li>}
          {listing.truncated && <li className="text-amber-700">{t.drive.truncated}</li>}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button disabled={disabled || fresh.length === 0} onClick={() => {
              onImport(driveUploadSources(fresh));
              // The upload list takes over; a second click would only re-send the same files.
              reset();
            }}>
            {fresh.length ? t.drive.import(fresh.length) : t.drive.nothingNew}
          </Button>
          <Button variant="ghost" disabled={disabled} onClick={reset}>
            {t.drive.another}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={search} className="space-y-3">
      <Field label={t.drive.linkLabel} hint={t.drive.linkHint}>
        <Input
          type="url"
          inputMode="url"
          dir="ltr"
          placeholder="https://drive.google.com/drive/folders/…"
          value={link}
          disabled={searching || disabled}
          onChange={(e) => {
            setLink(e.target.value);
            setError(null);
          }}
        />
      </Field>
      {error && (
        <p className="flex items-start gap-2 text-sm text-red-600">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" loading={searching} disabled={disabled || !link.trim()}>
          {searching ? t.drive.searching(progress) : t.drive.find}
        </Button>
        {searching && (
          <Button type="button" variant="ghost" onClick={() => abortRef.current?.abort()}>
            {t.common.cancel}
          </Button>
        )}
      </div>
      <p className="flex items-start gap-2 text-xs text-slate-500">
        <Info size={14} className="mt-0.5 shrink-0" /> {t.drive.heicNote}
      </p>
    </form>
  );
}
