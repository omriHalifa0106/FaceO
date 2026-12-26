// src/components/SaveButton.tsx — saves photos right away: no dialog in between.
import { Download, ImageDown } from 'lucide-react';
import { Button } from '@/components/ui';
import { useSave } from '@/hooks/useSave';
import { useI18n } from '@/i18n/I18nProvider';
import type { DownloadablePhoto } from '@/lib/download';
import { savePhotos, savesToPhone } from '@/lib/savePhotos';

export default function SaveButton({ photos, className }: { photos: DownloadablePhoto[]; className?: string }) {
  const { t } = useI18n();
  const saving = useSave().step === 'saving';
  const Icon = savesToPhone ? ImageDown : Download;
  return (
    <Button
      className={className}
      disabled={!photos.length || saving}
      onClick={(e) => {
        e.stopPropagation(); // previews close on any tap
        savePhotos(photos);
      }}
    >
      <Icon size={18} /> {savesToPhone ? t.save.toGallery : t.save.toComputer}
    </Button>
  );
}
