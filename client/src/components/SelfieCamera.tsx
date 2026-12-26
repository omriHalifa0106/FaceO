// src/components/SelfieCamera.tsx — take one selfie with a computer's webcam.
// (Phones open their own camera app through <input capture>.)
import { useEffect, useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { Button } from '@/components/ui';
import { useI18n } from '@/i18n/I18nProvider';

export default function SelfieCamera({ onPhoto, onClose, onError }: { onPhoto: (photo: File) => void; onClose: () => void; onError: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const { t } = useI18n();
  const errorRef = useRef(onError);
  useEffect(() => {
    errorRef.current = onError;
  });

  useEffect(() => {
    let stream: MediaStream | null = null;
    let closed = false;
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 } }, audio: false })
      .then((s) => {
        if (closed) return s.getTracks().forEach((track) => track.stop());
        stream = s;
        if (videoRef.current) {
          videoRef.current.srcObject = s;
          void videoRef.current.play().catch(() => {});
        }
      })
      .catch(() => !closed && errorRef.current());
    return () => {
      closed = true;
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const take = () => {
    const video = videoRef.current;
    if (!video?.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    canvas.toBlob((blob) => blob && onPhoto(new File([blob], 'selfie.jpg', { type: 'image/jpeg' })), 'image/jpeg', 0.92);
  };

  return (
    <div className="space-y-2">
      <video ref={videoRef} playsInline muted onLoadedData={() => setReady(true)} className="mx-auto max-h-72 w-full -scale-x-100 rounded-2xl bg-black object-contain" />
      <div className="flex gap-2">
        <Button className="flex-1 py-3" disabled={!ready} onClick={take}>
          <Camera size={16} /> {t.quickSelfie.take}
        </Button>
        <Button variant="secondary" onClick={onClose}>{t.face.closeCamera}</Button>
      </div>
    </div>
  );
}
