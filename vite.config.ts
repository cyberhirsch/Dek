import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'node:path'
import fs from 'node:fs'
import { parseDeck, serializeDeck, emptyDeck } from './src/core/deck'
import { uniqueSlug } from './src/core/names'
import type { Slide, DeckConfig } from './src/core/types'

const ROOT = __dirname
const DECK_PATH = path.resolve(ROOT, 'deck.md')
const EXAMPLE_PATH = path.resolve(ROOT, 'deck.example.md')
const DECKS_DIR = path.resolve(ROOT, 'decks')

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

/** On a fresh clone deck.md is gitignored/absent — seed it from the example. */
function ensureDeck() {
  if (!fs.existsSync(DECK_PATH) && fs.existsSync(EXAMPLE_PATH)) {
    fs.copyFileSync(EXAMPLE_PATH, DECK_PATH)
  }
}

/** Map a client `file` id to a safe absolute path (no traversal). */
function resolveDeck(file: string | null): string {
  if (!file || file === 'deck.md') return DECK_PATH
  if (file === 'deck.example.md') return EXAMPLE_PATH
  const m = /^decks\/([a-zA-Z0-9_-]+)\.md$/.exec(file)
  if (m) return path.join(DECKS_DIR, `${m[1]}.md`)
  throw new Error(`invalid deck file: ${file}`)
}

/** Each deck keeps its images in a dedicated "<name> Assets" folder right next to
 *  its `.md` (mirroring the local-folder backend), e.g. `deck.md` →
 *  `deck Assets/`, `decks/talk.md` → `decks/talk Assets/`. Returns the absolute
 *  dir plus the root-relative URL the dev server serves it under. */
function assetsFor(file: string | null): { dir: string; urlPrefix: string } {
  const p = resolveDeck(file)
  const base = path.basename(p, '.md')
  const dir = path.join(path.dirname(p), `${base} Assets`)
  const rel = path.relative(ROOT, dir).split(path.sep).join('/')
  return { dir, urlPrefix: '/' + rel }
}

/** A decks/ filename that doesn't clobber an existing deck (…, -2, -3). */
function uniqueDeckPath(name: string): { fileName: string; dest: string } {
  const base = uniqueSlug(name, (s) => fs.existsSync(path.join(DECKS_DIR, `${s}.md`)))
  const fileName = `${base}.md`
  return { fileName, dest: path.join(DECKS_DIR, fileName) }
}

function deckTitle(p: string): string | undefined {
  try {
    return parseDeck(fs.readFileSync(p, 'utf-8')).config.deck
  } catch {
    return undefined
  }
}

/** Last-modified time of a deck file in ms, or 0 if it doesn't exist. Used to
 *  detect external edits (an LLM or text editor changing `deck.md` under an open
 *  browser) so autosave can't silently clobber them. */
function deckMtime(p: string): number {
  try {
    return fs.statSync(p).mtimeMs
  } catch {
    return 0
  }
}

function listDecks() {
  const out: Array<{ file: string; name: string }> = []
  ensureDeck()
  if (fs.existsSync(DECK_PATH)) out.push({ file: 'deck.md', name: deckTitle(DECK_PATH) ?? 'deck.md' })
  if (fs.existsSync(DECKS_DIR)) {
    for (const f of fs.readdirSync(DECKS_DIR).sort()) {
      if (f.endsWith('.md')) {
        const p = path.join(DECKS_DIR, f)
        out.push({ file: `decks/${f}`, name: deckTitle(p) ?? f.replace(/\.md$/, '') })
      }
    }
  }
  if (fs.existsSync(EXAMPLE_PATH)) out.push({ file: 'deck.example.md', name: 'Example' })
  return out
}

/** If the client's `baseMtime` is older than the file on disk, the file was
 *  edited externally since the client last read it — return a conflict payload
 *  (so the write is refused) instead of clobbering. A 1 ms slack absorbs float
 *  jitter in the JSON round-trip. Undefined baseMtime skips the check (first
 *  save of a session, or a client that doesn't track mtimes). */
function externalEdit(p: string, baseMtime?: number): { conflict: true; mtime: number } | null {
  if (baseMtime == null || !fs.existsSync(p)) return null
  const cur = deckMtime(p)
  return cur - baseMtime > 1 ? { conflict: true, mtime: cur } : null
}

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let b = ''
    req.on('data', (c) => (b += c))
    req.on('end', () => resolve(b))
  })
}

function json(res: import('node:http').ServerResponse, code: number, data: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(data))
}

/** Dev-only API: lists/round-trips deck files and handles image uploads. */
function dekApi() {
  return {
    name: 'dek-api',
    configureServer(server: import('vite').ViteDevServer) {
      server.middlewares.use(async (req, res, next) => {
        const u = new URL(req.url ?? '', 'http://localhost')
        const url = u.pathname
        const file = u.searchParams.get('file')
        try {
          // Serve a deck's dedicated "<name> Assets/" folder (these live next to
          // the .md, outside Vite's public/, so they need an explicit route).
          const decoded = decodeURIComponent(url)
          if (req.method === 'GET' && / Assets\//.test(decoded)) {
            const abs = path.resolve(ROOT, decoded.replace(/^\/+/, ''))
            if (abs.startsWith(ROOT + path.sep) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
              res.writeHead(200, { 'Content-Type': MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream' })
              fs.createReadStream(abs).pipe(res)
              return
            }
          }

          // Narration audio: `voice/` next to the deck file.
          if (url === '/api/voice-list' && req.method === 'GET') {
            const vd = path.join(path.dirname(resolveDeck(file)), 'voice')
            return json(res, 200, { files: fs.existsSync(vd) ? fs.readdirSync(vd).filter((f) => f.endsWith('.wav')) : [] })
          }
          if (url === '/api/voice' && req.method === 'PUT') {
            const name = u.searchParams.get('name') ?? ''
            if (!/^([0-9a-f]{12}\.wav|voiced\.json)$/.test(name)) return json(res, 400, { error: 'bad name' })
            const vd = path.join(path.dirname(resolveDeck(file)), 'voice')
            fs.mkdirSync(vd, { recursive: true })
            const chunks: Buffer[] = []
            for await (const c of req) chunks.push(c as Buffer)
            fs.writeFileSync(path.join(vd, name), Buffer.concat(chunks))
            return json(res, 200, { ok: true })
          }
          if (url === '/api/voice' && req.method === 'DELETE') {
            const name = u.searchParams.get('name') ?? ''
            if (!/^[0-9a-f]{12}[.]wav$/.test(name)) return json(res, 400, { error: 'bad name' })
            const abs = path.join(path.dirname(resolveDeck(file)), 'voice', name)
            if (fs.existsSync(abs)) fs.rmSync(abs)
            return json(res, 200, { ok: true })
          }
          if (url === '/api/voice' && req.method === 'GET') {
            const name = u.searchParams.get('name') ?? ''
            if (!/^([\w.-]+\.wav|voiced\.json)$/.test(name)) return json(res, 400, { error: 'bad name' })
            const abs = path.join(path.dirname(resolveDeck(file)), 'voice', name)
            if (!fs.existsSync(abs)) return json(res, 404, { error: 'no such voice file' })
            res.writeHead(200, { 'Content-Type': 'audio/wav' })
            fs.createReadStream(abs).pipe(res)
            return
          }

          if (url === '/api/decks' && req.method === 'GET') {
            return json(res, 200, { decks: listDecks() })
          }

          if (url === '/api/deck' && req.method === 'GET') {
            const p = resolveDeck(file)
            if (p === DECK_PATH) ensureDeck()
            if (!fs.existsSync(p)) return json(res, 404, { error: 'deck not found' })
            res.writeHead(200, { 'Content-Type': 'application/json', 'X-Deck-Mtime': String(deckMtime(p)) })
            return res.end(JSON.stringify(parseDeck(fs.readFileSync(p, 'utf-8'))))
          }

          // Cheap poll for external edits: just the current on-disk mtime.
          if (url === '/api/deck-mtime' && req.method === 'GET') {
            return json(res, 200, { mtime: deckMtime(resolveDeck(file)) })
          }

          // Replace one slide by index.
          if (url === '/api/slide' && req.method === 'PUT') {
            const p = resolveDeck(file)
            const { index, slide, baseMtime } = JSON.parse(await readBody(req)) as {
              index: number
              slide: Slide
              baseMtime?: number
            }
            const conflict = externalEdit(p, baseMtime)
            if (conflict) return json(res, 409, conflict)
            const deck = parseDeck(fs.readFileSync(p, 'utf-8'))
            if (index < 0 || index >= deck.slides.length)
              return json(res, 400, { error: `bad index ${index}` })
            deck.slides[index] = slide
            fs.writeFileSync(p, serializeDeck(deck), 'utf-8')
            return json(res, 200, { ok: true, mtime: deckMtime(p) })
          }

          // Replace the whole deck (reorder/add/delete, whole-deck edits).
          if (url === '/api/deck' && req.method === 'PUT') {
            const p = resolveDeck(file)
            const { config, slides, baseMtime } = JSON.parse(await readBody(req)) as {
              config: DeckConfig
              slides: Slide[]
              baseMtime?: number
            }
            const conflict = externalEdit(p, baseMtime)
            if (conflict) return json(res, 409, conflict)
            fs.writeFileSync(p, serializeDeck({ config, slides }), 'utf-8')
            return json(res, 200, { ok: true, mtime: deckMtime(p) })
          }

          // Save the current deck under a new name in decks/.
          if (url === '/api/save-as' && req.method === 'POST') {
            const { name, config, slides } = JSON.parse(await readBody(req)) as {
              name: string
              config: DeckConfig
              slides: Slide[]
            }
            fs.mkdirSync(DECKS_DIR, { recursive: true })
            const { fileName, dest } = uniqueDeckPath(name)
            const cfg = { ...config, deck: name || config.deck }
            fs.writeFileSync(dest, serializeDeck({ config: cfg, slides }), 'utf-8')
            return json(res, 200, { ok: true, file: `decks/${fileName}` })
          }

          // Create a new empty deck (just a blank cover slide) in decks/.
          if (url === '/api/new' && req.method === 'POST') {
            const { name } = JSON.parse(await readBody(req)) as { name: string }
            fs.mkdirSync(DECKS_DIR, { recursive: true })
            const { fileName, dest } = uniqueDeckPath(name)
            fs.writeFileSync(dest, serializeDeck(emptyDeck(name)), 'utf-8')
            return json(res, 200, { ok: true, file: `decks/${fileName}` })
          }

          if (url === '/api/upload' && req.method === 'POST') {
            const { filename, dataUrl } = JSON.parse(await readBody(req)) as {
              filename: string
              dataUrl: string
            }
            const b64 = dataUrl.replace(/^data:[^;]+;base64,/, '')
            const { dir, urlPrefix } = assetsFor(file)
            fs.mkdirSync(dir, { recursive: true })
            const ext = path.extname(filename) || '.png'
            const base = path.basename(filename, ext).replace(/[^a-zA-Z0-9_-]/g, '_')
            const name = `${base}_${Date.now()}${ext}`
            fs.writeFileSync(path.join(dir, name), Buffer.from(b64, 'base64'))
            // URL-encode the space in "<name> Assets" so the <img src> is valid.
            return json(res, 200, { ok: true, url: `${urlPrefix.replace(/ /g, '%20')}/${name}` })
          }
        } catch (e) {
          return json(res, 500, { error: (e as Error).message })
        }
        next()
      })
    },
  }
}

/**
 * Offline: emit `sw.js`, a service worker that keeps the whole built app (every
 * chunk, worker and font of this build) in the browser's cache, so the
 * installed app opens without a network. The file list and cache name come from
 * the bundle, so every deploy installs a fresh cache and drops the old one.
 */
function offlineSw() {
  return {
    name: 'dek-offline-sw',
    apply: 'build' as const,
    generateBundle(this: import('rollup').PluginContext, _opts: unknown, bundle: import('rollup').OutputBundle) {
      // .woff duplicates every .woff2 for old browsers — no browser that can
      // install Dek needs it.
      const built = Object.keys(bundle).filter((f) => !f.endsWith('.map') && !f.endsWith('.woff') && f !== 'sw.js')
      const files = [...new Set(['./', 'index.html', 'favicon.png', 'icon-192.png', 'manifest.webmanifest', ...built])]
      let h = 0
      for (const c of files.join('|')) h = (Math.imul(31, h) + c.charCodeAt(0)) | 0
      const source = SW_SOURCE.replace('__VERSION__', (h >>> 0).toString(36)).replace('__FILES__', JSON.stringify(files))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}

const SW_SOURCE = `// Dek offline service worker — generated by vite.config.ts (offlineSw).
const CACHE = 'dek-__VERSION__'
const FILES = __FILES__
self.addEventListener('install', (e) => {
  self.skipWaiting()
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(FILES.map((f) => c.add(new Request(f, { cache: 'reload' }))))))
})
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('dek-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})
const inScope = (u) => u.origin === location.origin && u.href.startsWith(self.registration.scope)
async function fromNetwork(req) {
  const res = await fetch(req)
  if (res.ok && res.type === 'basic') {
    const copy = res.clone()
    caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {})
  }
  return res
}
self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (!inScope(url)) return
  if (req.mode === 'navigate') {
    // The page: fresh from the network when there is one (so a deploy shows
    // up), the cached copy when not. Query strings (?view=audience, ?join=)
    // are the same page.
    e.respondWith(
      Promise.race([
        fetch(req),
        new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 4000)),
      ]).catch(async () => (await caches.match('index.html')) || (await caches.match(req, { ignoreSearch: true })) || Response.error()),
    )
    return
  }
  // Built files carry a hash in their name and never change: cache first.
  e.respondWith(caches.match(req).then((hit) => hit || fromNetwork(req)))
})
`

export default defineConfig(({ command }) => ({
  // Relative base so the static build works under any path (e.g. GitHub Pages
  // project site at /<repo>/). Dev stays at '/'.
  base: command === 'build' ? './' : '/',
  plugins: [vue(), dekApi(), offlineSw()],
  server: {
    // Autosave writes deck files (and uploaded images) into the project root via
    // the dev API. deck.example.md is also pulled into the module graph by a
    // `?raw` import (browser-build seeding), so a save would otherwise trigger a
    // full HMR page reload — a visible flicker mid-edit. Keep these out of the
    // watcher: their content is owned by the app, not by source HMR.
    watch: {
      ignored: ['**/deck.md', '**/deck.example.md', '**/decks/**', '**/public/Assets/**', '**/* Assets/**'],
    },
  },
}))
