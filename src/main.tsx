import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './lib/socket' // Force socket initialization
import { registerSW } from 'virtual:pwa-register'
import { capturePwaUpdateHook } from './lib/updater/updateService'

const isTauriDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// Global PWA Event Capture (moved out of inline HTML script for strict CSP)
if (typeof window !== 'undefined') {
  (window as Window & { deferredPWAEvent?: unknown }).deferredPWAEvent = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    (window as Window & { deferredPWAEvent?: unknown }).deferredPWAEvent = e;
    window.dispatchEvent(new CustomEvent('pwa-prompt-ready'));
  });
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      refetchOnWindowFocus: true,
      retry: 2,
    },
  },
})

if (isTauriDesktop) {
  // Ensure desktop WebView2 never gets stuck on a stale Service Worker cache
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then((regs) => {
      regs.forEach((reg) => void reg.unregister());
    }).catch(() => {});
  }
} else {
  // Advanced PWA registration with update detection (Web / PWA only)
  const updateSW = registerSW({
    onNeedRefresh() {
      console.log('New content available, user will be prompted to refresh.');
      capturePwaUpdateHook(updateSW);
      window.dispatchEvent(new CustomEvent('pwa-update-available'));
    },
    onOfflineReady() {
      console.log('App ready to work offline.');
    },
  })
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </React.StrictMode>,
)