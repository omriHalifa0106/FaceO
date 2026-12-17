// src/components/SignOutDialog.tsx — sign out, with an in-app confirmation for guests.
//
// A guest has no way back in after signing out, so they confirm first. This is
// an in-app dialog on purpose: window.confirm is blocked or auto-dismissed by
// some in-app browsers (where invite links are often opened), which made the
// button silently do nothing.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n/I18nProvider';

export function useSignOut() {
  const { isGuest, signOut } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const doSignOut = async () => {
    setBusy(true);
    await signOut();
    setBusy(false);
    setConfirming(false);
    navigate('/login', { replace: true });
  };

  const request = () => {
    if (isGuest) setConfirming(true);
    else void doSignOut();
  };

  const dialog = (
    <Modal open={confirming} onClose={() => !busy && setConfirming(false)} title={t.guest.signOutTitle}>
      <p className="text-sm text-slate-600">{t.guest.signOutConfirm}</p>
      <div className="mt-5 flex flex-col gap-2 sm:flex-row-reverse">
        <Button
          onClick={() => {
            setConfirming(false);
            navigate('/profile');
          }}
          disabled={busy}
        >
          {t.guest.saveFirst}
        </Button>
        <Button variant="danger" loading={busy} onClick={() => void doSignOut()}>
          {t.guest.signOutAnyway}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
          {t.common.cancel}
        </Button>
      </div>
    </Modal>
  );

  return { request, busy, dialog };
}
