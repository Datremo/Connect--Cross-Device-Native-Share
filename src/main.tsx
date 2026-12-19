import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import '@fontsource-variable/geist'
import '@fontsource-variable/jetbrains-mono'
import './index.css'
import App from './App'
import { CopyPage } from './components/CopyPage'
import { takeCopyText } from './lib/util/copyLink'
import { Toaster } from './components/ui/sonner'

// a scanned "Scan to copy" QR opens this page with the text in #copy=…: no session starts
const copyText = takeCopyText()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      {copyText !== null ? <CopyPage text={copyText} /> : <App />}
      <Toaster position="top-center" offset={68} mobileOffset={64} visibleToasts={3} />
    </MotionConfig>
  </StrictMode>,
)

// Service worker: app-shell caching only (never session data). Lazy so it
// stays out of the critical path.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void import('virtual:pwa-register').then(({ registerSW }) => registerSW({ immediate: true }))
}
