import { createApp } from 'vue'
// Dek's two typefaces, bundled rather than loaded from Google Fonts, so the
// installed app looks right offline.
import '@fontsource/cormorant-garamond/300.css'
import '@fontsource/cormorant-garamond/300-italic.css'
import '@fontsource/cormorant-garamond/400.css'
import '@fontsource/cormorant-garamond/400-italic.css'
import '@fontsource/cormorant-garamond/700.css'
import '@fontsource/cormorant-garamond/700-italic.css'
import '@fontsource/jetbrains-mono/300.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import './styles/base.css'
import { setupInstall } from './pwa/install'

setupInstall()

// Each deploy emits freshly hashed chunks and deletes the previous ones. A tab
// still running the old `index-*.js` — from cache, or simply left open — then
// requests a lazy chunk (mermaid, JSZip, pdf.js) that no longer exists, and the
// dynamic import rejects with "Failed to fetch dynamically imported module".
// Nothing is wrong except that the page is stale, so reload into the current build.
//
// Rate-limit rather than reload unconditionally: if the chunk is missing for some
// other reason, an unguarded reload loops forever. One attempt per 10 s, then the
// error is allowed to surface where it can be seen.
const STALE_RELOAD = 'dek:stale-reload'
window.addEventListener('vite:preloadError', (event) => {
  const last = Number(sessionStorage.getItem(STALE_RELOAD) ?? 0)
  if (Date.now() - last < 10_000) return // we just reloaded and it's still broken
  event.preventDefault()
  sessionStorage.setItem(STALE_RELOAD, String(Date.now()))
  location.reload()
})

// A file (or link) dropped just outside an in-app dropzone would otherwise make
// the browser navigate to it — opening the image in a new view and throwing away
// the deck. Swallow file/URL drops everywhere except real text fields, so a
// near-miss on the canvas is a harmless no-op instead of a navigation. The app's
// own drop handlers still fire (they run on bubbling, before this); preventDefault
// only cancels the *browser's* default, never the app's emit.
function isTextField(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName))
}
function guardStrayDrop(e: DragEvent) {
  if (isTextField(e.target)) return
  const types = e.dataTransfer ? Array.from(e.dataTransfer.types) : []
  if (types.includes('Files') || types.includes('text/uri-list')) e.preventDefault()
}
window.addEventListener('dragover', guardStrayDrop)
window.addEventListener('drop', guardStrayDrop)

// `?view=audience` loads the audience window that the presenter view opens
// (slides only, for the projector) instead of the full editor app.
// `?join=<session>` is the phone page for voting in a live poll.
// Each page loads only its own code: a phone voting never downloads the editor.
const params = new URLSearchParams(location.search)
const root = params.has('join')
  ? import('./components/JoinWindow.vue')
  : params.get('view') === 'audience'
    ? import('./components/AudienceWindow.vue')
    : import('./App.vue')
void root.then((m) => createApp(m.default).mount('#app'))
