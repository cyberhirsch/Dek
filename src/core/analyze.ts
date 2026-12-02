import type { Deck, GalleryItem, LayoutId, PollSpec, Slide } from './types'
import { LAYOUT_IDS } from './types'
import { tableImages } from './table'
import { GALLERY_MAX_CROP, GALLERY_MIN_AREA, galleryDisplay } from './gallery'

export type IssueKind = 'schema' | 'asset' | 'review'
export type IssueSeverity = 'error' | 'warning' | 'info'

export interface DeckIssue {
  kind: IssueKind
  severity: IssueSeverity
  slide: number
  field?: string
  message: string
}

export type AssetKind = 'local' | 'remote' | 'data' | 'blob' | 'unknown' | 'orphan'

export interface AssetUse {
  slide: number
  field: string
}

export interface AssetRef {
  ref: string
  kind: AssetKind
  uses: AssetUse[]
  approxBytes?: number
  /** Basename on disk — set for `local` (derived from ref) and `orphan` (the
   *  unreferenced file). Used to match against the folder listing and to delete. */
  filename?: string
}

export interface DeckAnalysis {
  issues: DeckIssue[]
  assets: AssetRef[]
  counts: Record<IssueSeverity, number>
}

type Field =
  | 'title'
  | 'poll'
  | 'subtitle'
  | 'byline'
  | 'text'
  | 'cite'
  | 'name'
  | 'role'
  | 'caption'
  | 'notes'
  | 'content'
  | 'items'
  | 'portraits'
  | 'image'
  | 'video'
  | 'poster'
  | 'side'
  | 'captionPos'
  | 'columns'
  | 'focus'
  | 'code'
  | 'body'
  | 'group'
  | 'table'

interface LayoutRule {
  required?: Field[]
  image?: Field[]
  list?: 'text' | 'gallery' | 'table'
}

const RULES: Record<LayoutId, LayoutRule> = {
  cover: { required: ['title'] },
  section: { required: ['title'] },
  statement: { required: ['text'] },
  speaker: { required: ['name'], image: ['portraits'] },
  text: { required: ['title', 'content'], list: 'text' },
  'text-image': { required: ['title', 'content', 'image'], image: ['image'], list: 'text' },
  'image-full': { required: ['image'], image: ['image'] },
  'image-caption': { required: ['image'], image: ['image'] },
  'video-embed': { required: ['video'], image: ['poster'] },
  gallery: { required: ['items'], image: ['items'], list: 'gallery' },
  diagram: { required: ['code'] },
  table: { required: ['table'], list: 'table' },
  poll: { required: ['title', 'poll'] },
  freeform: {},
}

// Content fields each layout actually renders (see SlideView.vue). A top-level
// field outside this set (and the universal set below) is content the layout
// silently drops — most often an LLM or hand-edit typo (`titel:`, `subtitle`
// on a `section`), which is exactly what the LLM path needs surfaced.
const KNOWN_FIELDS: Record<LayoutId, string[]> = {
  cover: ['title', 'subtitle', 'byline'],
  section: ['title'],
  statement: ['text', 'cite'],
  speaker: ['name', 'role', 'portraits'],
  text: ['title', 'content', 'steps'],
  'text-image': ['title', 'content', 'steps', 'image', 'side', 'imageRatio', 'focus', 'imageFit', 'imageLink', 'imageInvert', 'imageDesaturate', 'caption'],
  'image-full': ['image', 'title', 'caption', 'focus', 'imageFit', 'imageLink', 'imageInvert', 'imageDesaturate'],
  'image-caption': ['image', 'caption', 'captionPos', 'focus', 'imageFit', 'imageLink', 'imageInvert', 'imageDesaturate'],
  'video-embed': ['video', 'poster', 'image', 'caption', 'videoFit', 'subtitles', 'muted', 'autoplay'],
  gallery: ['title', 'items', 'columns', 'labelPos', 'imageFit'],
  diagram: ['title', 'code'],
  table: ['title', 'table'],
  poll: ['title', 'poll'],
  freeform: ['body', 'elements'],
}

// Fields valid on any slide regardless of layout: the discriminator, the
// reversible-switch stash, sidebar grouping, speaker notes, and the canvas
// overlay (any layout may carry free-positioned elements).
const UNIVERSAL_FIELDS = new Set(['layout', 'stash', 'group', 'notes', 'elements'])

/** A well-formed `focus` is either absent or `{x, y, scale}` all numeric. A
 *  malformed one (e.g. an LLM writing `focus: center`) silently breaks pan/zoom. */
function isValidFocus(f: unknown): boolean {
  if (f == null) return true
  if (typeof f !== 'object' || Array.isArray(f)) return false
  const o = f as Record<string, unknown>
  return typeof o.x === 'number' && typeof o.y === 'number' && typeof o.scale === 'number'
}

const TEXT_LAYOUTS = new Set<LayoutId>(['cover', 'section', 'statement', 'text', 'text-image'])

function isBlank(v: unknown): boolean {
  if (v == null) return true
  if (typeof v === 'string') return v.trim() === ''
  if (Array.isArray(v)) return v.length === 0
  return false
}

function issue(
  issues: DeckIssue[],
  slide: number,
  severity: IssueSeverity,
  kind: IssueKind,
  message: string,
  field?: string,
) {
  issues.push({ slide, field, severity, kind, message })
}

function isGalleryItem(v: unknown): v is GalleryItem {
  return !!v && typeof v === 'object' && typeof (v as GalleryItem).image === 'string'
}


function validateSlide(slide: Slide, index: number, issues: DeckIssue[]) {
  const n = index + 1
  if (!LAYOUT_IDS.includes(slide.layout)) {
    issue(issues, n, 'error', 'schema', `Unknown layout "${slide.layout}".`, 'layout')
    return
  }

  const rule = RULES[slide.layout]
  for (const field of rule.required ?? []) {
    if (isBlank(slide[field])) issue(issues, n, 'warning', 'schema', `Missing ${field}.`, field)
  }

  // Unexpected fields — content the layout won't render (typos, wrong layout).
  const known = KNOWN_FIELDS[slide.layout]
  for (const key of Object.keys(slide)) {
    if (UNIVERSAL_FIELDS.has(key) || known.includes(key)) continue
    issue(issues, n, 'warning', 'schema', `Field "${key}" isn't rendered by the ${slide.layout} layout.`, key)
  }

  if (slide.imageFit != null && slide.imageFit !== 'cover' && slide.imageFit !== 'contain') {
    issue(issues, n, 'warning', 'schema', 'imageFit must be cover or contain.', 'imageFit')
  }
  if (slide.layout === 'poll' && slide.poll) {
    const p = slide.poll as Partial<PollSpec>
    if (!['choice', 'words', 'scale'].includes(p.kind as string))
      issue(issues, n, 'warning', 'schema', 'poll.kind must be choice, words or scale.', 'poll')
    else if (p.kind === 'choice' && (!Array.isArray(p.options) || p.options.filter((o: unknown) => String(o).trim()).length < 2))
      issue(issues, n, 'warning', 'schema', 'A choice poll needs at least two options.', 'poll')
  }

  if (!isValidFocus(slide.focus)) {
    issue(issues, n, 'warning', 'schema', 'Malformed focus — expected { x, y, scale }.', 'focus')
  }

  if (rule.list === 'text') {
    const lines = typeof slide.content === 'string' ? slide.content.split('\n').filter((l) => l.trim()) : []
    if (typeof slide.content !== 'string' || !lines.length) {
      issue(issues, n, 'warning', 'schema', 'Expected a text content block.', 'content')
    } else if (lines.length > 9) {
      issue(issues, n, 'info', 'review', 'Long content block may need splitting.', 'content')
    }
  }

  if (rule.list === 'gallery') {
    if (!Array.isArray(slide.items)) {
      issue(issues, n, 'warning', 'schema', 'Expected gallery items.', 'items')
    } else {
      const missing = slide.items.filter((it) => typeof it !== 'string' && !isGalleryItem(it)).length
      if (missing) issue(issues, n, 'warning', 'schema', 'Gallery contains items without an image.', 'items')
      const badFit = slide.items.filter((it) => isGalleryItem(it) && it.fit != null && it.fit !== 'cover' && it.fit !== 'contain').length
      if (badFit) issue(issues, n, 'warning', 'schema', 'Gallery item fit must be cover or contain.', 'items')
      const badFocus = slide.items.filter((it) => isGalleryItem(it) && !isValidFocus(it.focus)).length
      if (badFocus) issue(issues, n, 'warning', 'schema', 'Gallery item has a malformed focus — expected { x, y, scale }.', 'items')
      if (slide.items.length > 6) issue(issues, n, 'info', 'review', 'Dense gallery may need review.', 'items')
    }
  }

  if (rule.list === 'table') {
    // Rows are read leniently (a scalar row is a one-cell row, short rows pad
    // out), so the only real error is having no grid at all.
    const t = slide.table
    if (!t || typeof t !== 'object' || !Array.isArray(t.rows)) {
      issue(issues, n, 'warning', 'schema', 'Expected a table with `rows`.', 'table')
    } else if (!t.rows.length) {
      issue(issues, n, 'warning', 'schema', 'Table has no rows.', 'table')
    }
  }

  if (slide.layout === 'freeform') {
    if (!isBlank(slide.body)) {
      issue(issues, n, 'info', 'review', 'Freeform HTML slide should be reviewed.', 'body')
    } else if (!(slide.elements && slide.elements.length)) {
      issue(issues, n, 'info', 'review', 'Empty freeform slide.', 'elements')
    }
  }

  if (TEXT_LAYOUTS.has(slide.layout) && typeof slide.title === 'string' && slide.title.length > 90) {
    issue(issues, n, 'info', 'review', 'Long title may overflow the layout.', 'title')
  }
}

function assetKind(ref: string): AssetKind {
  if (ref.startsWith('data:')) return 'data'
  if (ref.startsWith('blob:')) return 'blob'
  if (/^https?:\/\//i.test(ref)) return 'remote'
  if (ref.trim()) return 'local'
  return 'unknown'
}

function approxDataBytes(ref: string): number | undefined {
  if (!ref.startsWith('data:')) return undefined
  const comma = ref.indexOf(',')
  if (comma < 0) return undefined
  const payload = ref.slice(comma + 1)
  return Math.round((payload.length * 3) / 4)
}

/** The on-disk filename a ref points at (its last path segment), or undefined for
 *  data/blob/empty refs that don't correspond to a file. */
function basename(ref: string): string | undefined {
  const base = ref.split('/').pop()
  return base && !ref.startsWith('data:') && !ref.startsWith('blob:') ? base : undefined
}

function addAsset(map: Map<string, AssetRef>, ref: unknown, slide: number, field: string) {
  if (typeof ref !== 'string' || !ref.trim()) return
  const key = ref
  let rec = map.get(key)
  if (!rec) {
    const kind = assetKind(key)
    rec = { ref: key, kind, uses: [], approxBytes: approxDataBytes(key) }
    if (kind === 'local') rec.filename = basename(key)
    map.set(key, rec)
  }
  rec.uses.push({ slide, field })
}

/**
 * Every asset a slide references — including what's parked in `stash`. A
 * layout switch hides fields it can't show there (an Image-Full → Text switch
 * stashes the image; Table → Text stashes the whole table), and switching back
 * restores them. They ARE references: missing them made the Review panel offer
 * to delete images that come back one click later. `prefix` locates stashed
 * uses in the report (`stash.image`).
 */
function collectAssets(slide: Slide, index: number, assets: Map<string, AssetRef>, prefix = '') {
  const n = index + 1
  addAsset(assets, slide.image, n, `${prefix}image`)
  addAsset(assets, slide.poster, n, `${prefix}poster`)
  for (const [i, p] of (slide.portraits ?? []).entries()) addAsset(assets, p, n, `${prefix}portraits[${i}]`)
  for (const [i, item] of (slide.items ?? []).entries()) {
    if (typeof item === 'string') {
      // A bare-string item is a picture only in a gallery. In `stash`, `items`
      // can only have come from a gallery (text items migrate to `content` at
      // parse time), so there a string is always an image.
      if (slide.layout === 'gallery' || prefix) addAsset(assets, item, n, `${prefix}items[${i}]`)
    } else if (isGalleryItem(item)) {
      addAsset(assets, item.image, n, `${prefix}items[${i}].image`)
    }
  }
  // Table cell images — the same walker for the layout and the canvas element,
  // so the two hosts can never disagree about which images a table uses.
  for (const img of tableImages(slide.table)) addAsset(assets, img.src, n, `${prefix}table.${img.path}`)
  // Freeform canvas images live on `elements[]`, not the semantic image fields.
  // Missing them here made every canvas/baked image look unreferenced — i.e. an
  // "orphan" the Review panel would offer to delete. They ARE references.
  for (const [i, el] of (slide.elements ?? []).entries()) {
    const e = el as { type: string; src?: string; video?: string; poster?: string; table?: Slide['table'] }
    const at = `${prefix}elements[${i}]`
    if (e.type === 'box' || e.type === 'image') addAsset(assets, e.src, n, `${at}.src`)
    else if (e.type === 'video') {
      addAsset(assets, e.video, n, `${at}.video`)
      addAsset(assets, e.poster, n, `${at}.poster`)
    } else if (e.type === 'table') {
      for (const img of tableImages(e.table)) addAsset(assets, img.src, n, `${at}.table.${img.path}`)
    }
  }
  // One level of stash only — stash is never itself stashed.
  if (!prefix && slide.stash && typeof slide.stash === 'object') {
    collectAssets({ ...(slide.stash as Slide), layout: slide.layout }, index, assets, 'stash.')
  }
}

/**
 * A gallery can no longer overflow (#52), but it can still fail quietly:
 * pictures too small to judge from the back of the room, or cropped away by
 * `cover`. Judged from the real layout, one issue per kind per slide.
 */
function galleryFitIssues(slide: Slide, n: number, sizeOf: NonNullable<AnalyzeOptions['naturalSize']>, issues: DeckIssue[]) {
  const shown = galleryDisplay(slide, sizeOf)
  const small = shown.filter((p) => p.w * p.h < GALLERY_MIN_AREA)
  if (small.length) {
    const least = small.reduce((a, b) => (a.w * a.h <= b.w * b.h ? a : b))
    issue(
      issues, n, 'warning', 'review',
      `${small.length === 1 ? 'A gallery picture shows' : `${small.length} gallery pictures show`} as small as ${Math.round(least.w)}×${Math.round(least.h)} px — too small to judge from the back of the room. Fewer pictures per slide, or labelPos: overlay.`,
      'items',
    )
  }
  const cropped = shown.filter((p) => p.crop > GALLERY_MAX_CROP)
  if (cropped.length) {
    const worst = Math.max(...cropped.map((p) => p.crop))
    issue(
      issues, n, 'info', 'review',
      `Gallery crops away up to ${Math.round(worst * 100)}% of a picture — imageFit: contain shows it whole.`,
      'items',
    )
  }
}

function assetIssues(assets: AssetRef[], issues: DeckIssue[]) {
  for (const asset of assets) {
    const first = asset.uses[0]
    if (!first) continue
    if (asset.kind === 'data') {
      const size = asset.approxBytes ?? 0
      const mb = size / 1024 / 1024
      issue(
        issues,
        first.slide,
        mb > 1 ? 'warning' : 'info',
        'asset',
        mb > 1 ? `Embedded image is ${mb.toFixed(1)} MB; consider saving it beside the deck.` : 'Image is embedded as a data URL.',
        first.field,
      )
    } else if (asset.kind === 'remote') {
      issue(issues, first.slide, 'info', 'asset', 'Remote image depends on network access.', first.field)
    }
  }
}

/** Files on disk that no slide references (by basename) become `orphan` assets:
 *  candidates for cleanup. Matching is by filename only, so a renamed/moved deck
 *  that still points at the same basename won't false-positive. */
function orphanAssets(referenced: AssetRef[], diskFiles: string[]): AssetRef[] {
  const used = new Set(referenced.map((a) => a.filename).filter((f): f is string => !!f))
  return diskFiles
    .filter((f) => !used.has(f))
    .map((f) => ({ ref: f, kind: 'orphan' as const, uses: [], filename: f }))
}

const ASSET_ORDER: Record<AssetKind, number> = { orphan: 0, data: 1, remote: 2, local: 3, blob: 4, unknown: 5 }

export interface AnalyzeOptions {
  /** Natural image sizes, where known — enables the gallery size and crop
   *  checks. Pictures without a size are simply not judged. */
  naturalSize?: (src: string) => { w: number; h: number } | undefined
}

export function analyzeDeck(deck: Deck, diskFiles?: string[], opts: AnalyzeOptions = {}): DeckAnalysis {
  const issues: DeckIssue[] = []
  const assetMap = new Map<string, AssetRef>()

  deck.slides.forEach((slide, index) => {
    validateSlide(slide, index, issues)
    collectAssets(slide, index, assetMap)
    if (slide.layout === 'gallery' && opts.naturalSize) galleryFitIssues(slide, index + 1, opts.naturalSize, issues)
  })

  const referenced = [...assetMap.values()]
  // Safety guard against mass false-orphaning: if the deck references NO local
  // files at all yet the folder is full, the deck almost certainly isn't the one
  // that owns these files (not yet loaded, failed to parse, or a wrong/blank
  // deck). Flagging every file as orphan there is how a whole folder of images
  // gets one-click deleted. Under-report orphans rather than risk that.
  const hasLocalRefs = referenced.some((a) => a.kind === 'local')
  const orphans = diskFiles && hasLocalRefs ? orphanAssets(referenced, diskFiles) : []
  for (const o of orphans) {
    issue(issues, 0, 'info', 'asset', `Unused asset "${o.filename}" in the folder.`, o.filename)
  }

  // Referenced local file that isn't on disk = a broken image (renamed/deleted).
  // Only run when we actually have a folder listing (a non-empty diskFiles),
  // since an empty list is indistinguishable from "backend has no folder" and
  // would false-flag every local image on the server/browser backends.
  if (diskFiles && diskFiles.length) {
    const onDisk = new Set(diskFiles)
    for (const asset of referenced) {
      if (asset.kind !== 'local' || !asset.filename || onDisk.has(asset.filename)) continue
      const first = asset.uses[0]
      if (first) issue(issues, first.slide, 'warning', 'asset', `Image "${asset.filename}" not found in the deck folder.`, first.field)
    }
  }

  const assets = [...referenced, ...orphans].sort((a, b) => {
    return (
      ASSET_ORDER[a.kind] - ASSET_ORDER[b.kind] ||
      (a.uses[0]?.slide ?? 0) - (b.uses[0]?.slide ?? 0) ||
      a.ref.slice(0, 120).localeCompare(b.ref.slice(0, 120))
    )
  })
  assetIssues(assets, issues)

  const counts: Record<IssueSeverity, number> = { error: 0, warning: 0, info: 0 }
  for (const i of issues) counts[i.severity] += 1

  return { issues, assets, counts }
}
