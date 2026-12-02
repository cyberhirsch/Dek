<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Deck } from '../core/types'
import { themeVars } from '../render/theme'
import { deckToPptx } from '../export/pptx'
import { qrPngDataUrl } from '../render/qr'
import SlideView from './SlideView.vue'
import { EXPORT_NARRATE_CSS, EXPORT_NARRATE_JS } from '../export/narrateRuntime'
import { lineId, slideBeats, stripVoiceTags } from '../core/narration'
import { readVoiceFile } from '../api'

const props = defineProps<{ deck: Deck }>()
const emit = defineEmits<{ close: [] }>()

const vars = computed(() => themeVars(props.deck.config))

// ── standalone-HTML presentation runtime ──────────────────────────────────────
// Embedded in the downloaded file so it behaves like the live present mode (one
// slide at a time, keyboard/wheel/click nav, fullscreen, overview, presenter view
// with notes + timer) — but with no editing and no dependencies.
const EXPORT_PRES_CSS = `
html,body{margin:0;height:100%;background:#050506;overflow:hidden;}
.dek-show{position:fixed;inset:0;}
.dek-show>.print-page{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);box-shadow:0 30px 80px rgba(0,0,0,.6);display:none;}
.dek-show>.print-page.active{display:block;}
.dek-clone{position:relative;overflow:hidden;}
.dek-hud{position:fixed;bottom:10px;right:14px;z-index:20;pointer-events:none;font:11px 'JetBrains Mono',monospace;color:rgba(230,236,242,.45);}
.dek-ov{position:fixed;inset:0;z-index:50;display:none;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px;padding:24px;overflow:auto;background:rgba(5,6,8,.97);}
.dek-ov-cell{position:relative;cursor:pointer;border:2px solid transparent;border-radius:8px;overflow:hidden;background:#0a0b0e;}
.dek-ov-cell.cur{border-color:#7fc7ff;}
.dek-ov-num{position:absolute;left:6px;top:4px;z-index:2;font:11px 'JetBrains Mono',monospace;color:rgba(230,236,242,.65);}
.dek-pres{position:fixed;inset:0;z-index:60;display:none;flex-direction:column;background:#050506;color:#e6ecf2;font-family:'JetBrains Mono',monospace;}
.dek-pres-head{display:flex;align-items:center;justify-content:space-between;padding:12px 20px;border-bottom:1px solid rgba(255,255,255,.08);font-size:13px;}
.dek-pres-clock{font-size:22px;color:#7fc7ff;}
.dek-pres-btn{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#e6ecf2;border-radius:7px;padding:4px 10px;cursor:pointer;font:inherit;font-size:11px;}
.dek-pres-body{flex:1;display:flex;gap:24px;padding:24px;min-height:0;}
.dek-pres-main{flex:2;display:flex;flex-direction:column;gap:10px;min-width:0;}
.dek-pres-side{flex:1;display:flex;flex-direction:column;gap:16px;min-width:0;}
.dek-pres-stage{position:relative;width:100%;overflow:hidden;border-radius:8px;}
.dek-lbl{text-transform:uppercase;letter-spacing:.08em;font-size:11px;color:rgba(230,236,242,.45);}
.dek-pres-notes-wrap{flex:1;display:flex;flex-direction:column;gap:8px;min-height:0;}
.dek-pres-notes{flex:1;overflow:auto;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:14px;white-space:pre-wrap;font-size:16px;line-height:1.5;}
.dek-end{color:rgba(230,236,242,.4);padding:16px 0;}
@media print{
  html,body{overflow:visible;background:#fff;}
  .dek-show{position:static;}
  .dek-show>.print-page{display:block!important;position:relative!important;top:auto;left:auto;transform:none!important;box-shadow:none;page-break-after:always;break-after:page;}
  .dek-hud,.dek-ov,.dek-pres{display:none!important;}
  @page{size:1280px 720px;margin:0;}
}
`

const EXPORT_PRES_JS = `
(function(){
  var show=document.querySelector('.dek-show'); if(!show) return;
  var pages=[].slice.call(show.children).filter(function(n){return n.classList.contains('print-page');});
  var notes=window.__DEK_NOTES||[];
  var hasPres=window.__DEK_PRESENTER!==false;
  var themeStyle=show.getAttribute('style')||'';
  var cur=0, ovEl=null, ovOpen=false, presWin=null, presOpen=false, t0=null, tick=null;
  function clampi(i){ return Math.max(0,Math.min(pages.length-1,i)); }
  function fit(){ var s=Math.min(window.innerWidth/1280, window.innerHeight/720); pages.forEach(function(p){ p.style.transform='translate(-50%,-50%) scale('+s+')'; }); }
  var changeFns=[];
  function render(){ pages.forEach(function(p,i){ p.classList.toggle('active', i===cur); }); if(ovOpen) markOv(); if(presOpen) fillPres(); changeFns.forEach(function(f){ f(cur); }); }
  // Videos: the poster's play button carries the player URL (data-dek-src);
  // clicking it swaps the poster for the player, leaving the slide restores it.
  var playing=[];
  function playIn(btn){ var src=btn.getAttribute('data-dek-src'); if(!src)return; var kind=btn.getAttribute('data-dek-kind'); var box=btn.parentNode; playing.push({box:box,html:box.innerHTML});
    if(getComputedStyle(box).position==='static') box.style.position='relative';
    var el=document.createElement(kind==='file'?'video':'iframe'); el.src=src; el.setAttribute('style','position:absolute;inset:0;width:100%;height:100%;border:0;background:#000;');
    if(kind==='file'){ el.controls=true; el.autoplay=true; if(btn.hasAttribute('data-dek-muted')) el.muted=true; } else { el.setAttribute('allow','autoplay; encrypted-media; fullscreen'); el.setAttribute('allowfullscreen',''); }
    box.innerHTML=''; box.appendChild(el);
    // YouTube refuses to play inside a file opened from disk (no web address to
    // report), so offer the video on YouTube itself as well.
    var watch=btn.getAttribute('data-dek-watch');
    if(kind==='youtube'&&location.protocol==='file:'&&watch){ var a=document.createElement('a'); a.href=watch; a.target='_blank'; a.rel='noopener'; a.textContent='Open on YouTube \u2197'; a.setAttribute('style','position:absolute;right:10px;bottom:10px;z-index:2;padding:4px 10px;border-radius:6px;background:rgba(0,0,0,.7);color:#fff;font:13px "JetBrains Mono",monospace;text-decoration:none;'); box.appendChild(a); } }
  function stopVideos(){ playing.forEach(function(p){ p.box.innerHTML=p.html; }); playing=[]; }
  function go(d){ stopVideos(); cur=clampi(cur+d); render(); }
  function jump(i){ stopVideos(); cur=clampi(i); render(); }
  function fs(){ try{ if(document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen(); }catch(e){} }
  function scaledClone(i,w,doc){ doc=doc||document; var wrap=doc.createElement('div'); wrap.className='dek-clone'; wrap.style.width=w+'px'; wrap.style.height=(w*720/1280)+'px'; var c=doc.importNode(pages[i],true); c.classList.add('active'); c.style.position='absolute'; c.style.top='0'; c.style.left='0'; c.style.margin='0'; c.style.boxShadow='none'; c.style.transform='scale('+(w/1280)+')'; c.style.transformOrigin='top left'; wrap.appendChild(c); return wrap; }
  function buildOv(){ ovEl=document.createElement('div'); ovEl.className='dek-ov'; pages.forEach(function(p,i){ var cell=document.createElement('div'); cell.className='dek-ov-cell'; cell.appendChild(scaledClone(i,248)); var n=document.createElement('span'); n.className='dek-ov-num'; n.textContent=String(i+1); cell.appendChild(n); cell.addEventListener('click',function(){ jump(i); toggleOv(false); }); ovEl.appendChild(cell); }); document.body.appendChild(ovEl); }
  function markOv(){ if(!ovEl)return; [].forEach.call(ovEl.children,function(c,i){ c.classList.toggle('cur',i===cur); }); }
  function toggleOv(v){ ovOpen=(v==null?!ovOpen:v); if(ovOpen&&!ovEl)buildOv(); if(ovEl)ovEl.style.display=ovOpen?'grid':'none'; if(ovOpen)markOv(); }
  // Presenter view — always a separate popped-out window (dual-screen). Only the
  // notes-bearing "presentation" export enables it (hasPres); the without-notes
  // export omits it entirely.
  function presMarkup(){ return '<div class="dek-pres" style="display:flex">'
    +'<div class="dek-pres-head"><span>Presenter</span><span class="dek-pres-clock">00:00</span>'
    +'<span><button class="dek-pres-btn" data-act="prev">&lsaquo; prev</button> <button class="dek-pres-btn" data-act="next">next &rsaquo;</button> <button class="dek-pres-btn" data-act="reset">reset</button> <button class="dek-pres-btn" data-act="exit">exit (P)</button></span></div>'
    +'<div class="dek-pres-body"><div class="dek-pres-main"><div class="dek-lbl dek-cur-lbl"></div><div class="dek-pres-stage dek-cur"></div></div>'
    +'<div class="dek-pres-side"><div><div class="dek-lbl">Next</div><div class="dek-pres-stage dek-next"></div></div>'
    +'<div class="dek-pres-notes-wrap"><div class="dek-lbl">Speaker notes</div><div class="dek-pres-notes"></div></div></div></div></div>'; }
  function wireActs(rootEl){ rootEl.addEventListener('click',function(e){ var a=e.target&&e.target.getAttribute&&e.target.getAttribute('data-act'); if(a==='exit')togglePres(false); else if(a==='reset')t0=Date.now(); else if(a==='next')go(1); else if(a==='prev')go(-1); }); }
  function copyStyles(d){ [].forEach.call(document.querySelectorAll('link[rel="stylesheet"],style'), function(n){ d.head.appendChild(n.cloneNode(true)); }); }
  function openPresWin(){ presWin=window.open('about:blank','dek-presenter','popup,width=1100,height=760'); if(!presWin){ alert('Please allow pop-ups for this page to open the presenter view.'); return false; } var d=presWin.document; d.open(); d.write('<!doctype html><html><head><meta charset="utf-8"><title>Presenter</title></head><body style="margin:0"></body></html>'); d.close(); copyStyles(d); d.body.setAttribute('style','margin:0;'+themeStyle); d.body.innerHTML=presMarkup(); d.addEventListener('keydown',onKey); wireActs(d); presWin.addEventListener('resize',function(){ if(presOpen)fillPres(); }); presWin.addEventListener('pagehide',function(){ if(presOpen)togglePres(false); }); return true; }
  function fillPres(){ var d=(presWin&&!presWin.closed)?presWin.document:null; if(!d)return; var main=d.querySelector('.dek-cur'); if(!main)return; main.innerHTML=''; main.appendChild(scaledClone(cur, main.clientWidth||640, d)); var nx=d.querySelector('.dek-next'); nx.innerHTML=''; if(cur+1<pages.length) nx.appendChild(scaledClone(cur+1, nx.clientWidth||300, d)); else nx.innerHTML='<div class="dek-end">- end -</div>'; d.querySelector('.dek-cur-lbl').textContent='Current  '+(cur+1)+' / '+pages.length; d.querySelector('.dek-pres-notes').textContent=notes[cur]||'No notes for this slide.'; }
  function togglePres(v){ if(!hasPres)return; presOpen=(v==null?!presOpen:v);
    if(presOpen){ if(!(presWin&&!presWin.closed)){ if(!openPresWin()){ presOpen=false; return; } } presWin.focus(); if(t0===null)t0=Date.now(); if(!tick)tick=setInterval(updClock,1000); fillPres(); updClock(); }
    else { if(presWin&&!presWin.closed)presWin.close(); presWin=null; if(tick){ clearInterval(tick); tick=null; } }
  }
  function updClock(){ var d=(presWin&&!presWin.closed)?presWin.document:null; if(!d||t0===null)return; var el=d.querySelector('.dek-pres-clock'); if(!el)return; var s=Math.floor((Date.now()-t0)/1000), m=Math.floor(s/60); s=s%60; el.textContent=(m<10?'0':'')+m+':'+(s<10?'0':'')+s; }
  function onKey(e){ var k=(e.key||'').toLowerCase(); if(e.key==='Escape'){ if(ovOpen){toggleOv(false);return;} if(presOpen){togglePres(false);return;} return; } if(e.key==='ArrowRight'||e.key===' '||e.key==='PageDown'||e.key==='ArrowDown'){e.preventDefault();go(1);} else if(e.key==='ArrowLeft'||e.key==='PageUp'||e.key==='ArrowUp'){e.preventDefault();go(-1);} else if(e.key==='Home'){e.preventDefault();jump(0);} else if(e.key==='End'){e.preventDefault();jump(pages.length-1);} else if(k==='f'){e.preventDefault();fs();} else if(k==='o'){e.preventDefault();toggleOv();} else if((k==='p'||k==='s')&&hasPres){e.preventDefault();togglePres();} }
  window.addEventListener('keydown',onKey);
  window.addEventListener('resize',function(){ fit(); if(presOpen)fillPres(); });
  window.addEventListener('wheel',function(e){ if(ovOpen||presOpen)return; go(e.deltaY>0?1:-1); },{passive:true});
  window.addEventListener('beforeunload',function(){ if(presWin&&!presWin.closed)presWin.close(); });
  show.addEventListener('click',function(e){ var t=e.target; if(t&&t.closest){ var b=t.closest('[data-dek-play]'); if(b){ e.stopPropagation(); playIn(b); return; } if(t.closest('video,iframe,a'))return; } if(!ovOpen&&!presOpen)go(1); });
  // For add-ons such as the narration player (export/narrateRuntime.ts).
  window.__dek={ cur:function(){ return cur; }, go:go, jump:jump, count:pages.length, onChange:function(f){ changeFns.push(f); } };
  fit(); render();
})();
`
const stack = ref<HTMLElement | null>(null)
const rendered = ref(0)
// Handout mode: each page shows a slide thumbnail + its speaker notes.
const mode = ref<'slides' | 'handout'>('slides')
const HANDOUT_SCALE = 400 / 1280
const visibleSlides = computed(() => props.deck.slides.slice(0, rendered.value))
const progress = computed(() => {
  if (!props.deck.slides.length) return 100
  return Math.round((rendered.value / props.deck.slides.length) * 100)
})

let cancelled = false
let timer: number | null = null
const FIRST_CHUNK = 12
const CHUNK = 24

function queueRender() {
  if (cancelled || rendered.value >= props.deck.slides.length) return
  timer = window.setTimeout(() => {
    rendered.value = Math.min(props.deck.slides.length, rendered.value + CHUNK)
    queueRender()
  }, 16)
}

function startRender() {
  cancelled = false
  rendered.value = Math.min(props.deck.slides.length, FIRST_CHUNK)
  queueRender()
}

async function renderAll() {
  rendered.value = props.deck.slides.length
  await nextTick()
}

async function printPdf() {
  await renderAll()
  window.print()
}

async function printHandout() {
  await renderAll()
  mode.value = 'handout'
  await nextTick()
  // Override the slide @page rule so handout pages print landscape.
  const pageStyle = document.createElement('style')
  pageStyle.textContent = '@page { size: letter landscape; margin: 0.3in 0.4in; }'
  document.head.appendChild(pageStyle)
  window.print()
  document.head.removeChild(pageStyle)
  mode.value = 'slides'
}

/** Collect every CSS rule the page has loaded into one string. */
function collectCss(): string {
  let out = ''
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      // @font-face rules point at the app's own font files; fontCss() inlines
      // the ones an export needs.
      for (const rule of Array.from(sheet.cssRules)) if (!(rule instanceof CSSFontFaceRule)) out += rule.cssText + '\n'
    } catch {
      /* cross-origin sheet (e.g. Google Fonts) — skip; we re-link it below */
    }
  }
  return out
}

/** Inline every image as a data URL so the downloaded file is self-contained:
 *  server paths (/Assets/…) and blob: URLs only resolve inside the app, so a
 *  standalone .html would otherwise show no media. */
async function inlineMedia(root: HTMLElement): Promise<string> {
  const clone = root.cloneNode(true) as HTMLElement
  const cache = new Map<string, string>()
  async function toData(url: string): Promise<string | null> {
    if (!url || url.startsWith('data:')) return url || null
    if (cache.has(url)) return cache.get(url)!
    try {
      const blob = await (await fetch(url)).blob()
      const data = await new Promise<string>((res, rej) => {
        const fr = new FileReader()
        fr.onload = () => res(fr.result as string)
        fr.onerror = rej
        fr.readAsDataURL(blob)
      })
      cache.set(url, data)
      return data
    } catch {
      return null
    }
  }
  await Promise.all(
    Array.from(clone.querySelectorAll('img')).map(async (img) => {
      const u = img.getAttribute('src')
      if (!u) return
      const d = await toData(u)
      if (d) img.setAttribute('src', d)
    }),
  )
  // inline-style background images (e.g. any url(...) a layout sets)
  await Promise.all(
    Array.from(clone.querySelectorAll<HTMLElement>('[style*="url("]')).map(async (el) => {
      const s = el.getAttribute('style') ?? ''
      const m = s.match(/url\(["']?([^"')]+)["']?\)/)
      if (!m) return
      const d = await toData(m[1])
      if (d) el.setAttribute('style', s.replace(m[1], d))
    }),
  )
  return clone.innerHTML
}

/** Dek's fonts for an exported file: the Western (latin) faces of Cormorant
 *  Garamond and JetBrains Mono, inlined as data URLs so the file needs no
 *  network. Other scripts fall back to the viewer's system fonts. If reading
 *  the font files fails, the file links Google Fonts instead. */
const GOOGLE_FONTS_LINK =
  '<link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,700;1,300;1,400;1,700&family=JetBrains+Mono:wght@300;400;500&display=swap" rel="stylesheet">'
let fontCssCache: Promise<string> | null = null
function fontCss(): Promise<string> {
  fontCssCache ??= (async () => {
    const faces: string[] = []
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRule[]
      try {
        rules = Array.from(sheet.cssRules)
      } catch {
        continue
      }
      for (const rule of rules) {
        if (!(rule instanceof CSSFontFaceRule)) continue
        const family = rule.style.getPropertyValue('font-family')
        if (!/Cormorant Garamond|JetBrains Mono/.test(family)) continue
        const range = rule.style.getPropertyValue('unicode-range')
        if (range && !/U\+0000-00?FF/i.test(range)) continue
        const m = /url\(["']?([^"')]+\.woff2)["']?\)/.exec(rule.style.getPropertyValue('src'))
        if (!m) continue
        const blob = await (await fetch(new URL(m[1], sheet.href ?? location.href))).blob()
        const data = await new Promise<string>((res, rej) => {
          const fr = new FileReader()
          fr.onload = () => res(fr.result as string)
          fr.onerror = () => rej(fr.error)
          fr.readAsDataURL(blob)
        })
        faces.push(
          `@font-face{font-family:${family};font-style:${rule.style.getPropertyValue('font-style')};font-weight:${rule.style.getPropertyValue('font-weight')};font-display:swap;src:url(${data.replace('application/octet-stream', 'font/woff2')}) format('woff2');${range ? `unicode-range:${range};` : ''}}`,
        )
      }
    }
    if (!faces.length) throw new Error('no fonts')
    return `<style>${faces.join('\n')}</style>`
  })().catch(() => {
    fontCssCache = null
    return GOOGLE_FONTS_LINK
  })
  return fontCssCache
}

/** Assemble the standalone presentation HTML document around already-prepared
 *  slide markup (media either inlined as data URLs or rewritten to asset paths). */
async function buildHtmlDoc(slidesHtml: string, withNotes = true, narration?: NarrationPayload): Promise<string> {
  const css = collectCss()
  const fontLink = await fontCss()
  const styleVars = Object.entries(vars.value)
    .map(([k, v]) => `${k}:${v}`)
    .join(';')
  // Speaker notes are only embedded for the "presentation" export; the
  // without-notes variant ships an empty array so private notes never leave.
  const notesJson = withNotes
    ? JSON.stringify(props.deck.slides.map((s) => s.notes ?? '')).replace(/</g, '\\u003c')
    : '[]'
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(props.deck.config.deck ?? 'Deck')}</title>
${fontLink}
<style>
${css}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact;}
.print-page{position:relative;width:1280px;height:720px;flex:none;}
${EXPORT_PRES_CSS}
${narration ? EXPORT_NARRATE_CSS : ''}
</style></head>
<body>
<div class="dek-show" style="${styleVars}">${slidesHtml}</div>
<div class="dek-hud">← → navigate · F fullscreen · O overview${withNotes ? ' · P presenter' : ''}${narration ? ' · Enter narration' : ''}</div>
<script>window.__DEK_NOTES=${notesJson};window.__DEK_PRESENTER=${withNotes};<\/script>
<script>${EXPORT_PRES_JS}<\/script>
${narration ? `<script>window.__DEK_NARRATION=${JSON.stringify(narration).replace(/</g, '\\u003c')};<\/script><script>${EXPORT_NARRATE_JS}<\/script>` : ''}
</body></html>`
}

function deckSlug(): string {
  return (props.deck.config.deck ?? 'deck').replace(/[^a-z0-9]+/gi, '_')
}
function triggerDownload(blob: Blob, filename: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
  URL.revokeObjectURL(a.href)
}

/** Per slide, its spoken passages: an MP3 of the local voice where one was
 *  generated (voice/<id>.wav, re-encoded small), else the text for the
 *  viewer's browser voice. Direction tags are stripped from the text; private
 *  notes never get in — only the `>` passages. */
type NarrationPayload = { src?: string; text: string }[][]
const packing = ref('')
async function narrationPayload(): Promise<NarrationPayload> {
  const { packVoice } = await import('../render/audioPack')
  const packed = new Map<string, string | null>()
  const total = props.deck.slides.reduce((n, s) => n + slideBeats(s).filter((b) => b.text).length, 0)
  let done = 0
  let voiced = 0
  const out: NarrationPayload = []
  for (const slide of props.deck.slides) {
    const beats: { src?: string; text: string }[] = []
    for (const b of slideBeats(slide)) {
      if (!b.text) continue
      const id = await lineId(b.text)
      if (!packed.has(id)) {
        const wav = await readVoiceFile(`${id}.wav`).catch(() => null)
        packed.set(id, wav ? await packVoice(wav).catch(() => null) : null)
      }
      const src = packed.get(id)
      if (src) voiced++
      beats.push({ text: stripVoiceTags(b.text), ...(src ? { src } : {}) })
      packing.value = `Packing narration ${++done} / ${total}…`
    }
    out.push(beats)
  }
  packing.value = total ? `Narration: ${voiced} of ${total} passages in the local voice, the rest by the browser voice.` : ''
  return out
}

async function downloadHtml(withNotes = true, withNarration = false) {
  await renderAll()
  await nextTick()
  const slidesHtml = stack.value ? await inlineMedia(stack.value) : ''
  const narration = withNarration ? await narrationPayload() : undefined
  const html = await buildHtmlDoc(slidesHtml, withNotes, narration)
  const suffix = withNarration ? '_narrated' : withNotes ? '' : '_no-notes'
  triggerDownload(new Blob([html], { type: 'text/html' }), `${deckSlug()}${suffix}.html`)
}

/** Pick a file extension for a fetched asset from its MIME type, falling back to
 *  the URL's own extension. */
function assetExt(blob: Blob, url: string): string {
  const byType: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
    'image/avif': 'avif',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
  }
  if (blob.type && byType[blob.type]) return byType[blob.type]
  const m = url.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)
  return m ? m[1].toLowerCase() : 'bin'
}

/** ZIP export: index.html alongside an assets/ folder, so media-heavy decks stay
 *  openable (a single all-inlined .html can grow past what a browser will load). */
async function downloadZip() {
  await renderAll()
  await nextTick()
  if (!stack.value) return
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  const assets = zip.folder('assets')!
  const clone = stack.value.cloneNode(true) as HTMLElement
  const cache = new Map<string, string>() // original url -> assets/<name>
  let n = 0
  async function toAsset(url: string): Promise<string | null> {
    // Leave data: URLs inline — they carry no external file to bundle.
    if (!url || url.startsWith('data:')) return null
    if (cache.has(url)) return cache.get(url)!
    try {
      const blob = await (await fetch(url)).blob()
      const rel = `assets/asset-${n++}.${assetExt(blob, url)}`
      assets.file(rel.slice('assets/'.length), blob)
      cache.set(url, rel)
      return rel
    } catch {
      return null
    }
  }
  await Promise.all(
    Array.from(clone.querySelectorAll('img')).map(async (img) => {
      const u = img.getAttribute('src')
      if (!u) return
      const r = await toAsset(u)
      if (r) img.setAttribute('src', r)
    }),
  )
  await Promise.all(
    Array.from(clone.querySelectorAll<HTMLElement>('[style*="url("]')).map(async (el) => {
      const s = el.getAttribute('style') ?? ''
      const m = s.match(/url\(["']?([^"')]+)["']?\)/)
      if (!m) return
      const r = await toAsset(m[1])
      if (r) el.setAttribute('style', s.replace(m[1], r))
    }),
  )
  await Promise.all(
    Array.from(clone.querySelectorAll<HTMLElement>('[data-dek-kind="file"][data-dek-src]')).map(async (b) => {
      const r = await toAsset(b.getAttribute('data-dek-src') ?? '')
      if (r) b.setAttribute('data-dek-src', r)
    }),
  )
  zip.file('index.html', await buildHtmlDoc(clone.innerHTML))
  const blob = await zip.generateAsync({ type: 'blob' })
  triggerDownload(blob, `${deckSlug()}.zip`)
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Fetch an image URL (server path, blob:, or data:) and return its raw bytes as
 *  base64 for embedding in the .pptx package. */
async function resolvePptxImage(url: string): Promise<{ base64: string; ext: string } | null> {
  try {
    const blob = await (await fetch(url)).blob()
    const ext = assetExt(blob, url)
    const base64 = await new Promise<string>((res, rej) => {
      const fr = new FileReader()
      fr.onload = () => {
        const s = fr.result as string
        res(s.slice(s.indexOf(',') + 1))
      }
      fr.onerror = rej
      fr.readAsDataURL(blob)
    })
    return { base64, ext }
  } catch {
    return null
  }
}

async function resolvePptxQr(text: string): Promise<{ base64: string; ext: string } | null> {
  try {
    const dataUrl = await qrPngDataUrl(text)
    return { base64: dataUrl.slice(dataUrl.indexOf(',') + 1), ext: 'png' }
  } catch {
    return null
  }
}

async function downloadPptx() {
  const blob = await deckToPptx(props.deck, resolvePptxImage, resolvePptxQr)
  triggerDownload(blob, `${deckSlug()}.pptx`)
}

onMounted(startRender)
watch(() => props.deck.slides.length, startRender)
onUnmounted(() => {
  cancelled = true
  if (timer) window.clearTimeout(timer)
})
</script>

<template>
  <div class="export-root" :style="vars">
    <div class="export-bar no-print">
      <div class="export-status">
        <span>Export — {{ rendered }} / {{ deck.slides.length }} slides</span>
        <span class="meter"><span :style="{ width: progress + '%' }" /></span>
        <span v-if="packing" class="packing">{{ packing }}</span>
      </div>
      <div class="actions">
        <button @click="printPdf">⎙ Print / Save as PDF</button>
        <button @click="printHandout">⎙ Print Handout (notes)</button>
        <button @click="downloadHtml(true)">⤓ Download HTML Presentation</button>
        <button @click="downloadHtml(false)">⤓ Download HTML (without Speaker Notes)</button>
        <button @click="downloadHtml(false, true)">⤓ Download HTML (with Narration)</button>
        <button @click="downloadZip">⤓ Download ZIP (HTML + assets)</button>
        <button @click="downloadPptx">⤓ Download PPTX</button>
        <button class="close" @click="emit('close')">Close</button>
      </div>
    </div>

    <!-- normal slide-per-page export -->
    <div v-if="mode === 'slides'" ref="stack" class="dek-export">
      <div v-for="(s, i) in visibleSlides" :key="i" class="print-page">
        <SlideView :slide="s" :config="deck.config" :index="i" :total="deck.slides.length" />
      </div>
    </div>

    <!-- handout: slide thumbnail (themed) + speaker notes on each page -->
    <div v-else class="dek-handout">
      <div v-for="(s, i) in deck.slides" :key="i" class="handout-page">
        <div class="handout-left">
          <div class="handout-thumb" :style="{ width: '400px', height: Math.round(400 * 720 / 1280) + 'px', ...vars }">
            <div :style="{ width: '1280px', height: '720px', transform: `scale(${HANDOUT_SCALE})`, transformOrigin: 'top left' }">
              <SlideView :slide="s" :config="deck.config" :index="i" :total="deck.slides.length" />
            </div>
          </div>
          <div class="handout-slide-num">{{ i + 1 }} / {{ deck.slides.length }}</div>
        </div>
        <div class="handout-right">
          <div class="handout-notes">{{ s.notes || '' }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.export-root {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: #050506;
  overflow-y: auto;
  font-family: 'JetBrains Mono', monospace;
}
.export-bar {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 18px;
  background: rgba(16, 18, 22, 0.95);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  color: #e6ecf2;
  font-size: 13px;
}
.export-status {
  display: flex;
  align-items: center;
  gap: 12px;
}
.packing {
  color: rgba(230, 236, 242, 0.6);
  font-size: 11px;
}
.meter {
  width: 150px;
  height: 5px;
  overflow: hidden;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
}
.meter span {
  display: block;
  height: 100%;
  background: #7fc7ff;
}
.actions {
  display: flex;
  gap: 8px;
}
.actions button {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: #e6ecf2;
  border-radius: 8px;
  padding: 6px 14px;
  cursor: pointer;
  font-family: inherit;
  font-size: 12px;
}
.actions button:hover { background: rgba(255, 255, 255, 0.12); }
.dek-export {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 24px;
  padding: 24px;
}
.print-page {
  position: relative;
  width: 1280px;
  height: 720px;
  flex: none;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
}
/* ── handout ── */
.dek-handout {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  padding: 24px;
}
.handout-page {
  display: flex;
  gap: 24px;
  background: #fff;
  color: #111;
  width: 960px;
  border-radius: 8px;
  overflow: hidden;
  padding: 20px 24px;
  box-sizing: border-box;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);
  align-items: flex-start;
}
.handout-left {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.handout-thumb {
  position: relative;
  overflow: hidden;
  border-radius: 4px;
  border: 1px solid #ccc;
  flex-shrink: 0;
}
.handout-slide-num {
  font-size: 11px;
  color: #888;
  text-align: right;
  font-family: 'JetBrains Mono', monospace;
}
.handout-right {
  flex: 1;
  min-width: 0;
  padding-top: 4px;
}
.handout-notes {
  font-size: 13px;
  line-height: 1.65;
  color: #222;
  white-space: pre-wrap;
  font-family: 'JetBrains Mono', monospace;
}
</style>

<style>
/* Global print rules (un-scoped) so only the slide pages print. */
@media print {
  body {
    background: #fff !important;
  }
  /* Force backgrounds/gradients (the dark theme + glow) to actually print,
     otherwise the browser drops them and every slide comes out white. */
  .export-root,
  .export-root * {
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .no-print {
    display: none !important;
  }
  /* hide all app chrome — print only the export stack */
  .app-root > :not(.export-root) {
    display: none !important;
  }
  .export-root {
    position: static !important;
    overflow: visible !important;
  }
  .dek-export {
    gap: 0 !important;
    padding: 0 !important;
  }
  .print-page {
    box-shadow: none !important;
    page-break-after: always;
    break-after: page;
  }
  @page {
    size: 1280px 720px;
    margin: 0;
  }
  /* handout mode: hide the normal export, show handout pages */
  .dek-handout {
    display: block !important;
    padding: 0 !important;
    gap: 0 !important;
  }
  .dek-handout .handout-page {
    page-break-after: always;
    break-after: page;
    box-shadow: none !important;
    border-radius: 0 !important;
    width: 100% !important;
  }
}
</style>
