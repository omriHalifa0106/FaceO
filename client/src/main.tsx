import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@/index.css'
import App from '@/App'
import { initNativeBackButton } from '@/lib/native'
import { initNativeAuthCallback } from '@/lib/oauth'
import { preconnectPhotoHost } from '@/lib/supabaseClient'

void initNativeBackButton()
void initNativeAuthCallback()
preconnectPhotoHost()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
