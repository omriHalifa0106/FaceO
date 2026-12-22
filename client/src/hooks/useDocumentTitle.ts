// src/hooks/useDocumentTitle.ts — the browser tab title, per page.
//
// The invite-link Pages Function (functions/join/[token].ts) puts the event
// name in <title> for link previews; without this the tab kept that name
// (or any earlier one) after navigating elsewhere.
import { useEffect, useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';

const APP = 'FaceO';

export function useDocumentTitle(title: string | null | undefined) {
  useEffect(() => {
    document.title = title ? `${title} · ${APP}` : APP;
  }, [title]);
}

/**
 * Mounted once above the routes: back to plain "FaceO" on every navigation.
 * A layout effect, so it runs before the new page's own (passive) title effect.
 */
export function useResetTitleOnNavigate() {
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    document.title = APP;
  }, [pathname]);
}
