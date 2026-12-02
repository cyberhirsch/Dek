// Install Dek as an app (Chrome/Edge): the browser offers it through the
// `beforeinstallprompt` event, which Dek keeps and replays from the deck
// menu's "Install Dek" item. The service worker (sw.js, emitted at build by
// vite.config's offlineSw plugin) is what makes the installed app work offline.
import { ref } from 'vue'

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferred: InstallPromptEvent | null = null
/** The browser offers installation right now. */
export const canInstall = ref(false)
/** Running as the installed app (its own window, not a browser tab). */
export const isInstalled = ref(
  typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches === true,
)

/** Called once from main.ts, before the app loads: the event can fire early. */
export function setupInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferred = e as InstallPromptEvent
    canInstall.value = true
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    canInstall.value = false
    isInstalled.value = true
  })
  // Only the built site has a service worker; the phone voting page doesn't
  // need one (it would download the whole editor for offline use).
  if (import.meta.env.PROD && 'serviceWorker' in navigator && !new URLSearchParams(location.search).has('join')) {
    void navigator.serviceWorker.register('sw.js').catch(() => {})
  }
}

export async function installApp() {
  if (!deferred) return
  const e = deferred
  deferred = null
  canInstall.value = false
  // A prompt can be shown once; if dismissed, Chrome fires a new event later.
  await e.prompt()
  await e.userChoice
}
