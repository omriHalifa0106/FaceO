// src/context/AuthContext.tsx — session, user and (non-biometric) profile for the whole app.
import { publicUrl } from '@/lib/appUrl';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Session, User as AuthUser } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabaseClient';
import { attempt, toAppError, type AppError, type Result } from '@/lib/result';
import { User as UserApi } from '@/api/entities';
import type { Profile, ProfileUpdate } from '@/types';

export interface SignUpInput {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
  captchaToken?: string;
  /** LEGAL_VERSION of the Terms + Privacy the person agreed to. */
  acceptedLegalVersion: string;
  /** In-app path the confirmation e-mail leads to. */
  returnTo?: string;
}

export interface AuthContextValue {
  session: Session | null;
  user: AuthUser | null;
  /** Row from public.users. Contains NO face data (face profiles live in the database only). */
  profile: Profile | null;
  isLoadingAuth: boolean;
  isAuthenticated: boolean;
  /**
   * Guest without an account (anonymous sign-in from an invite link). The
   * database limits guests to the photos they are in: no uploads, groups,
   * members or other people's faces. Converting keeps the same user id.
   */
  isGuest: boolean;
  authError: AppError | null;
  clearAuthError: () => void;
  signIn: (email: string, password: string, captchaToken?: string) => Promise<Result<true>>;
  /** needsConfirmation = true when the project requires email confirmation. */
  signUp: (input: SignUpInput) => Promise<Result<{ needsConfirmation: boolean }>>;
  /** Anonymous sign-in for the invite flow. captchaToken is needed when CAPTCHA is on. */
  signInAsGuest: (captchaToken?: string) => Promise<Result<true>>;
  /**
   * Guest → real account with an e-mail address. Same user id, so nothing
   * moves. needsConfirmation: the account is saved once the link in the
   * e-mail is opened (then a password can be set in Profile).
   */
  convertGuestWithEmail: (email: string, acceptedLegalVersion: string) => Promise<Result<{ needsConfirmation: boolean }>>;
  /** Store the Terms + Privacy version the user agreed to (guest saving with Google). */
  acceptLegal: (acceptedLegalVersion: string) => Promise<Result<true>>;
  signOut: () => Promise<void>;
  sendPasswordReset: (email: string, captchaToken?: string) => Promise<Result<true>>;
  updatePassword: (password: string) => Promise<Result<true>>;
  refreshProfile: () => Promise<Profile | null>;
  updateProfile: (patch: ProfileUpdate) => Promise<Result<Profile>>;
  /** Replace the cached profile after an update done elsewhere (e.g. avatar upload). */
  setProfile: (profile: Profile) => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

/** User metadata that records agreement to the Terms + Privacy (sign-up, guest saving). */
function legalMetadata(version: string) {
  return { legal_version: version, legal_accepted_at: new Date().toISOString() };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  const [authError, setAuthError] = useState<AppError | null>(null);
  const loadedForUser = useRef<string | null>(null);

  const loadProfile = useCallback(async (userId: string | null): Promise<Profile | null> => {
    if (!userId) {
      loadedForUser.current = null;
      setProfile(null);
      return null;
    }
    const res = await UserApi.me();
    if (res.error) {
      setAuthError(res.error);
      return null;
    }
    loadedForUser.current = userId;
    setProfile(res.data);
    return res.data;
  }, []);

  useEffect(() => {
    let active = true;

    supabase.auth.getSession().then(async ({ data, error }) => {
      if (!active) return;
      if (error) setAuthError(toAppError(error, 'Could not restore your session'));
      setSession(data.session);
      await loadProfile(data.session?.user.id ?? null);
      if (active) setIsLoadingAuth(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      if (!active) return;
      setSession(next);
      const uid = next?.user.id ?? null;
      // Calling supabase inside this callback can deadlock the auth lock; defer it.
      if (event === 'SIGNED_OUT') {
        loadedForUser.current = null;
        setProfile(null);
      } else if (uid && uid !== loadedForUser.current) {
        setTimeout(() => {
          if (active) void loadProfile(uid);
        }, 0);
      }
    });

    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [loadProfile]);

  // A guest who confirmed their e-mail (maybe in another browser) or linked
  // Google is no longer anonymous, but this tab's token still says so until it
  // is refreshed. Refresh when the guest comes back to the app.
  const isGuest = !!session?.user.is_anonymous;
  useEffect(() => {
    if (!isGuest) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void supabase.auth.refreshSession();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [isGuest]);

  const signIn = useCallback<AuthContextValue['signIn']>(async (email, password, captchaToken) => {
    setAuthError(null);
    const res = await attempt(async () => {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password, options: { captchaToken } });
      if (error) throw error;
      return true as const;
    }, 'Sign in failed');
    if (res.error) setAuthError(res.error);
    return res;
  }, []);

  const signUp = useCallback<AuthContextValue['signUp']>(async ({ email, password, fullName, phone, captchaToken, acceptedLegalVersion, returnTo = '/' }) => {
    setAuthError(null);
    const res = await attempt(async () => {
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: {
            full_name: fullName.trim(),
            phone: phone?.trim() || null,
            ...legalMetadata(acceptedLegalVersion),
          },
          emailRedirectTo: publicUrl(returnTo),
          captchaToken,
        },
      });
      if (error) throw error;
      // With email confirmation on, Supabase hides existing accounts (no
      // error, to prevent enumeration) and returns a user with no identities.
      if (data.user && !data.session && data.user.identities?.length === 0) {
        throw Object.assign(new Error('User already registered'), { code: 'user_already_exists' });
      }
      return { needsConfirmation: !data.session };
    }, 'Sign up failed');
    if (res.error) setAuthError(res.error);
    return res;
  }, []);

  const signInAsGuest = useCallback<AuthContextValue['signInAsGuest']>(async (captchaToken) => {
    setAuthError(null);
    const res = await attempt(async () => {
      const { error } = await supabase.auth.signInAnonymously(captchaToken ? { options: { captchaToken } } : undefined);
      if (error) throw error;
      return true as const;
    }, 'Could not continue as a guest');
    if (res.error) setAuthError(res.error);
    return res;
  }, []);

  const convertGuestWithEmail = useCallback<AuthContextValue['convertGuestWithEmail']>(
    (email, acceptedLegalVersion) =>
      attempt(async () => {
        const { data, error } = await supabase.auth.updateUser(
          { email: email.trim(), data: legalMetadata(acceptedLegalVersion) },
          { emailRedirectTo: publicUrl('/profile?saved=1') },
        );
        if (error) {
          if (error.code === 'email_exists') {
            throw Object.assign(new Error('User already registered'), { code: error.code });
          }
          throw error;
        }
        // With confirmations on, the address waits in new_email until the link is opened.
        return { needsConfirmation: !!data.user?.new_email || !!data.user?.is_anonymous };
      }, 'Could not save your account'),
    [],
  );

  const signOut = useCallback(async () => {
    const { error } = await supabase.auth.signOut();
    if (error) setAuthError(toAppError(error, 'Sign out failed'));
    setSession(null);
    setProfile(null);
    loadedForUser.current = null;
  }, []);

  const sendPasswordReset = useCallback<AuthContextValue['sendPasswordReset']>(
    (email, captchaToken) =>
      attempt(async () => {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: publicUrl('/reset-password'),
          captchaToken,
        });
        if (error) throw error;
        return true as const;
      }, 'Could not send the reset email'),
    [],
  );

  const updatePassword = useCallback<AuthContextValue['updatePassword']>(
    (password) =>
      attempt(async () => {
        const { error } = await supabase.auth.updateUser({ password });
        if (error) throw error;
        return true as const;
      }, 'Could not update the password'),
    [],
  );

  const refreshProfile = useCallback(
    () => loadProfile(session?.user.id ?? null),
    [loadProfile, session?.user.id],
  );

  const updateProfile = useCallback<AuthContextValue['updateProfile']>(async (patch) => {
    const res = await UserApi.update(patch);
    if (res.data) setProfile(res.data);
    return res;
  }, []);

  const acceptLegal = useCallback<AuthContextValue['acceptLegal']>(
    (acceptedLegalVersion) =>
      attempt(async () => {
        const { error } = await supabase.auth.updateUser({ data: legalMetadata(acceptedLegalVersion) });
        if (error) throw error;
        return true as const;
      }, 'Could not save your account'),
    [],
  );

  const clearAuthError = useCallback(() => setAuthError(null), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user: session?.user ?? null,
      profile,
      isLoadingAuth,
      isAuthenticated: !!session,
      isGuest,
      authError,
      clearAuthError,
      signIn,
      signUp,
      signInAsGuest,
      convertGuestWithEmail,
      acceptLegal,
      signOut,
      sendPasswordReset,
      updatePassword,
      refreshProfile,
      updateProfile,
      setProfile,
    }),
    [session, isGuest, profile, isLoadingAuth, authError, signIn, signUp, signInAsGuest, convertGuestWithEmail, acceptLegal, signOut, sendPasswordReset, updatePassword, refreshProfile, updateProfile],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** Convenience: the signed-in user's id, or throws if used on a public page. */
// eslint-disable-next-line react-refresh/only-export-components
export function useUserId(): string {
  const { user } = useAuth();
  if (!user) throw new Error('useUserId requires an authenticated user');
  return user.id;
}
