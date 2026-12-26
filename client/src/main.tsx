import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@/index.css'
import App from '@/App'
import { initNativeBackButton } from '@/lib/native'
import { initNativeAuthCallback } from '@/lib/oauth'
import { primeFromUrl } from '@/lib/firstPage'
import ErrorBoundary from '@/components/ErrorBoundary'
import { preconnectPhotoHost } from '@/lib/supabaseClient'

void initNativeBackButton()
void initNativeAuthCallback()
preconnectPhotoHost()
primeFromUrl(window.location.pathname)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
