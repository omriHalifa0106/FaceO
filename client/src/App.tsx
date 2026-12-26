// src/App.tsx — routes
import { useEffect, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { I18nProvider } from '@/i18n/I18nProvider';
import Layout from '@/components/Layout';
import { useResetTitleOnNavigate } from '@/hooks/useDocumentTitle';
import { Spinner } from '@/components/ui';
import { setUploadUser } from '@/lib/uploadQueue';

import Login from '@/pages/Login';
import Register from '@/pages/Register';
import { ForgotPassword, ResetPassword } from '@/pages/PasswordReset';
import Home from '@/pages/Home';
import Groups from '@/pages/Groups';
import GroupDetails from '@/pages/GroupDetails';
import FolderScreen from '@/pages/FolderScreen';
import Upload from '@/pages/Upload';
import MyGallery from '@/pages/MyGallery';
import Profile from '@/pages/Profile';
import JoinGroup from '@/pages/JoinGroup';
import Welcome from '@/pages/Welcome';
import Legal from '@/pages/Legal';
import NotFound from '@/pages/NotFound';

/** Where a guest (no account) lands: everything they can see is "photos of me". */
const GUEST_HOME = '/me/photos';

/**
 * Signed-in pages. Guests (anonymous sign-in from an invite) only get the
 * pages marked guestOk; the database enforces the same limits.
 */
function Protected({ children, guestOk = false }: { children: ReactNode; guestOk?: boolean }) {
  const { isAuthenticated, isGuest, isLoadingAuth } = useAuth();
  const location = useLocation();
  if (isLoadingAuth) return <Spinner />;
  if (!isAuthenticated) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  // Say why, once, on the page they land on (Layout shows it).
  if (isGuest && !guestOk) return <Navigate to={GUEST_HOME} replace state={{ guestBlocked: true }} />;
  return <Layout>{children}</Layout>;
}

/** "/": a guest has no dashboard; their home is their photos (no "needs an account" notice). */
function HomeRoute() {
  const { isGuest } = useAuth();
  if (isGuest) return <Navigate to={GUEST_HOME} replace />;
  return <Protected><Home /></Protected>;
}

function AppRoutes() {
  useResetTitleOnNavigate();
  // Uploads belong to the signed-in user: resume theirs, stop on sign-out. Guests can't upload.
  const { user, isGuest } = useAuth();
  const uploadUser = user && !isGuest ? user.id : null;
  useEffect(() => setUploadUser(uploadUser), [uploadUser]);
  return (
    <Routes>
      {/* Public */}
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/welcome" element={<Welcome />} />
      <Route path="/join/:token" element={<JoinGroup />} />
      <Route path="/privacy" element={<Legal doc="privacy" />} />
      <Route path="/terms" element={<Legal doc="terms" />} />

      {/* Authenticated */}
      <Route path="/" element={<HomeRoute />} />
      <Route path="/groups" element={<Protected guestOk><Groups /></Protected>} />
      <Route path="/groups/:groupId" element={<Protected guestOk><GroupDetails /></Protected>} />
      <Route path="/groups/:groupId/people/:kind/:personId" element={<Protected><FolderScreen /></Protected>} />
      <Route path="/upload" element={<Protected><Upload /></Protected>} />
      <Route path="/me/photos" element={<Protected guestOk><MyGallery /></Protected>} />
      <Route path="/profile" element={<Protected guestOk><Profile /></Protected>} />

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

export default function App() {
  return (
    <I18nProvider>
      <AuthProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </AuthProvider>
    </I18nProvider>
  );
}
