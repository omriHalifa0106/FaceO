// src/components/Layout.tsx — app shell for authenticated pages
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Home, Images, LogOut, Menu, Plus, ScanFace, ShieldCheck, Upload, User as UserIcon, Users, X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useBackHandler } from '@/hooks/useBackHandler';
import { useActivity } from '@/hooks/useActivity';
import { startActivityPolling } from '@/lib/activity';
import { Avatar, cn } from '@/components/ui';
import Logo from '@/components/Logo';
import { useSignOut } from '@/components/SignOutDialog';
import SaveStatus from '@/components/SaveStatus';
import UploadStatus from '@/components/UploadStatus';
import GuestLimits from '@/components/GuestLimits';
import { useI18n } from '@/i18n/I18nProvider';

const NAV = [
  { to: '/', key: 'home', icon: Home, end: true },
  { to: '/groups', key: 'groups', icon: Users, end: false },
  { to: '/upload', key: 'upload', icon: Upload, end: false },
  { to: '/me/photos', key: 'photosOfMe', icon: Images, end: false },
  { to: '/profile', key: 'profile', icon: UserIcon, end: false },
] as const;
/** Guests (no account) only have their photos, their groups and their profile. */
/** Uploading happens inside an event, so on phones its place goes to "New event", in the middle. */
const BOTTOM_BAR_KEYS = ['home', 'groups', 'photosOfMe', 'profile'];
const NEW_EVENT = '/groups?create=1';
const GUEST_NAV_KEYS = new Set<string>(['groups', 'photosOfMe', 'profile']);

export default function Layout({ children }: { children: ReactNode }) {
  const { profile, user, isGuest } = useAuth();
  const { t } = useI18n();
  const signOut = useSignOut();
  // A guest who opened a members-only page was redirected here (App.tsx Protected).
  const guestBlocked = !!(useLocation().state as { guestBlocked?: boolean } | null)?.guestBlocked;
  const [mobileOpen, setMobileOpen] = useState(false);
  useBackHandler(mobileOpen, () => setMobileOpen(false));
  // Layout only renders for signed-in users: poll "what's new" while it's mounted.
  useEffect(() => startActivityPolling(), []);
  const activity = useActivity();
  const badgeFor = (key: (typeof NAV)[number]['key']) => (key === 'groups' ? activity.total : 0);
  const navItems = isGuest ? NAV.filter((item) => GUEST_NAV_KEYS.has(item.key)) : NAV;
  const bottomItems = isGuest ? navItems : navItems.filter((item) => BOTTOM_BAR_KEYS.includes(item.key));
  const badge = (n: number, className: string) =>
    n > 0 && (
      <span
        className={cn('min-w-5 rounded-full bg-red-500 px-1.5 text-center text-[11px] font-bold leading-5 text-white', className)}
        aria-label={t.activity.badgeLabel(n)}
      >
        {n > 99 ? '99+' : n}
      </span>
    );
  const name = profile?.full_name || user?.email || '';

  const nav = (
    <nav className="space-y-1 p-4">
      {!isGuest && (
        <Link
          to={NEW_EVENT}
          onClick={() => setMobileOpen(false)}
          className="mb-3 flex min-h-12 items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-800"
        >
          <Plus size={19} /> {t.nav.newEvent}
        </Link>
      )}
      {navItems.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          onClick={() => setMobileOpen(false)}
          className={({ isActive }) =>
            cn(
              'flex items-center gap-3 rounded-xl px-4 py-2.5 text-sm transition-colors',
              isActive ? 'bg-teal-50 font-semibold text-teal-700' : 'text-slate-600 hover:bg-slate-50',
            )
          }
        >
          <item.icon size={19} />
          <span className="flex-1">{t.nav[item.key]}</span>
          {badge(badgeFor(item.key), '')}
        </NavLink>
      ))}
    </nav>
  );

  const footer = (
    <div className="shrink-0 border-t border-slate-100 p-4">
      {profile && !profile.face_enrolled_at && (
        <NavLink
          to="/profile"
          onClick={() => setMobileOpen(false)}
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-3 text-sm font-medium leading-snug text-amber-900 hover:bg-amber-100"
        >
          <ScanFace size={18} className="mt-px shrink-0" aria-hidden /> <span>{t.nav.setUpFace}</span>
        </NavLink>
      )}
      <div className="mb-3 flex items-center gap-3 px-1">
        <Avatar name={name} avatarKey={profile?.avatar_key} />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-slate-900">{profile?.full_name || t.nav.yourAccount}</p>
          <p className="truncate text-xs text-slate-500">{isGuest ? t.guest.badge : user?.email}</p>
        </div>
      </div>
      <button
        onClick={() => {
          setMobileOpen(false);
          signOut.request();
        }}
        disabled={signOut.busy}
        className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-red-700 transition-colors hover:bg-red-50 disabled:opacity-50"
      >
        <LogOut size={17} className="rtl:-scale-x-100" /> {t.nav.signOut}
      </button>
    </div>
  );

  const logo = <Logo />;

  return (
    <div className="min-h-screen bg-slate-50">
      {signOut.dialog}
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 start-0 hidden w-64 flex-col border-e border-slate-200 bg-white md:flex">
        <div className="shrink-0 border-b border-slate-100 p-6">{logo}</div>
        {/* Only the links scroll, so account + sign out stay on screen on short windows. */}
        <div className="min-h-0 flex-1 overflow-y-auto">{nav}</div>
        {footer}
      </aside>

      {/* Mobile top bar + drawer (account actions); main navigation is the bottom bar. */}
      <header className="sticky top-0 z-40 flex items-center justify-between border-b border-slate-200 bg-white px-4 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:hidden">
        {logo}
        <button onClick={() => setMobileOpen((o) => !o)} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100" aria-label={t.common.menu}>
          {mobileOpen ? <X size={22} /> : <Menu size={22} />}
        </button>
      </header>
      {/* Drawer sits above the top and bottom bars and has its own header, so nothing
          is hidden behind them; safe-area padding keeps it clear of the status/nav bars. */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 md:hidden" onClick={() => setMobileOpen(false)}>
          <aside
            className="absolute inset-y-0 start-0 flex w-[min(20rem,85vw)] flex-col bg-white pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2">
              {logo}
              <button onClick={() => setMobileOpen(false)} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100" aria-label={t.common.close}>
                <X size={22} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">{nav}</div>
            {footer}
          </aside>
        </div>
      )}

      <main className="p-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:ms-64 md:p-8">
        {isGuest && (
          // Guests lose everything when the browser data goes: keep the way out visible.
          <NavLink
            to="/profile"
            className="mx-auto mb-4 flex max-w-6xl items-center gap-2 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 hover:bg-amber-100"
          >
            <ShieldCheck size={18} className="shrink-0" /> {t.saveAccount.banner}
          </NavLink>
        )}
        {isGuest && guestBlocked && (
          <div className="mx-auto mb-4 max-w-6xl rounded-xl border border-slate-200 bg-white px-4 py-1" role="status">
            <GuestLimits text={t.guestLimits.blocked} />
          </div>
        )}
        <UploadStatus />
        <div className="mx-auto max-w-6xl">{children}</div>
        <SaveStatus />
      </main>

      {/* Phone bottom bar: primary navigation within reach of the thumb. */}
      <nav
        aria-label={t.common.menu}
        style={{ gridTemplateColumns: `repeat(${bottomItems.length + (isGuest ? 0 : 1)}, minmax(0, 1fr))` }}
        className="fixed inset-x-0 bottom-0 z-40 grid border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        {!isGuest && (
          <Link
            to={NEW_EVENT}
            // Middle column; the four links flow around it.
            className="col-start-3 row-start-1 flex h-16 flex-col items-center justify-end gap-0.5 pb-2 text-[11px] font-semibold text-teal-700"
          >
            <span className="-mt-6 flex h-12 w-12 items-center justify-center rounded-full bg-teal-700 text-white shadow-lg ring-4 ring-white">
              <Plus size={26} />
            </span>
            {t.nav.newEvent}
          </Link>
        )}
        {bottomItems.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) =>
              cn(
                'row-start-1 flex h-16 flex-col items-center justify-center gap-0.5 text-[11px] font-medium',
                isActive ? 'text-teal-700' : 'text-slate-500',
              )
            }
          >
            {({ isActive }) => (
              <>
                <span className={cn('relative flex h-7 w-12 items-center justify-center rounded-full', isActive && 'bg-teal-50')}>
                  <item.icon size={21} />
                  {badge(badgeFor(item.key), 'absolute -top-1 end-0.5')}
                </span>
                {t.nav.short[item.key]}
              </>
            )}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
