// Layout conversion — switching a slide's layout while keeping content consistent.
//
// Every layout is a combination of a few canonical CONTENT SLOTS (heading, lede,
// prose, caption, image, gallery, video, diagram, portraits). `LAYOUT_FIELDS`
// maps each layout's concrete field names to those slots. Converting a slide:
//   1. read the source layout's fields (or un-bake a freeform canvas) into a pool
//      of concrete fields, plus anything previously parked in `stash`,
//   2. fill the target layout's fields from that pool (slot-matched, with a small
//      lede⇄prose interchange so a statement reads as text and vice-versa),
//   3. park everything the target can't show in `stash` so the switch is
//      reversible ("Map + keep hidden"), marking it explicitly in the .md.
//
// Freeform is special: → freeform bakes fields into positioned elements; freeform
// → semantic best-effort un-bakes (first text box→heading, rest→prose, images→
// image/gallery, etc.), parking leftover canvas objects under `stash.elements`.

import type { Slide, LayoutId, SlideElement, BoxElement, VideoElement, DiagramElement, TableElement, GalleryItem, TableData } from './types'
import { bakeToElements, type BakeOptions } from './bake'
import { contentToTable, tableShape } from './table'

type Slot = 'heading' | 'lede' | 'prose' | 'caption' | 'image' | 'gallery' | 'video' | 'diagram' | 'portraits' | 'table'

/** Which concrete field each layout uses for each slot it supports. */
const LAYOUT_FIELDS: Record<LayoutId, Partial<Record<Slot, string>>> = {
  cover: { heading: 'title', lede: 'subtitle', caption: 'byline' },
  section: { heading: 'title' },
  statement: { lede: 'text', caption: 'cite' },
  speaker: { heading: 'name', caption: 'role', portraits: 'portraits' },
  text: { heading: 'title', prose: 'content' },
  'text-image': { heading: 'title', prose: 'content', image: 'image', caption: 'caption' },
  'image-full': { heading: 'title', caption: 'caption', image: 'image' },
  'image-caption': { caption: 'caption', image: 'image' },
  'video-embed': { caption: 'caption', video: 'video' },
  gallery: { heading: 'title', gallery: 'items' },
  diagram: { heading: 'title', diagram: 'code' },
  table: { heading: 'title', table: 'table' },
  poll: { heading: 'title' },
  freeform: {},
}

// Candidate concrete fields for each slot, in priority order. The lede⇄prose
// overlap is deliberate: a statement's sentence and a text body are "the main
// writing" at different scales, so they fill in for each other.
const SLOT_CANDIDATES: Record<Slot, string[]> = {
  heading: ['title', 'name'],
  lede: ['text', 'subtitle', 'content', 'table'],
  prose: ['content', 'text', 'subtitle', 'table'],
  caption: ['caption', 'cite', 'byline', 'role'],
  image: ['image', 'items', 'table'],
  gallery: ['items', 'image', 'table'],
  video: ['video'],
  diagram: ['code'],
  portraits: ['portraits'],
  table: ['table', 'items', 'content', 'image'],
}

// Modifier fields travel with their parent media slot; parked if the target can't use them.
const MOD_SUPPORT: Record<string, LayoutId[]> = {
  focus: ['text-image', 'image-full', 'image-caption'],
  imageFit: ['text-image', 'image-full', 'image-caption', 'gallery'],
  imageLink: ['text-image', 'image-full', 'image-caption'],
  imageInvert: ['text-image', 'image-full', 'image-caption'],
  imageDesaturate: ['text-image', 'image-full', 'image-caption'],
  side: ['text-image'],
  captionPos: ['image-caption'],
  columns: ['gallery'],
  labelPos: ['gallery'],
  poster: ['video-embed'],
  videoFit: ['video-embed'],
  subtitles: ['video-embed'],
  muted: ['video-embed'],
  autoplay: ['video-embed'],
}
const MOD_FIELDS = Object.keys(MOD_SUPPORT)

const isBox = (e: SlideElement): e is BoxElement => e.type === 'box'
// An image is a box carrying a src; a text box is a box with content and no src.
const isImgBox = (e: SlideElement): e is BoxElement => isBox(e) && nonEmpty(e.src)
const isTextBox = (e: SlideElement): e is BoxElement => isBox(e) && nonEmpty(e.content) && !nonEmpty(e.src)

function nonEmpty(v: unknown): boolean {
  if (v == null) return false
  if (typeof v === 'string') return v.trim() !== ''
  if (Array.isArray(v)) return v.length > 0
  return true
}

/** Best-effort un-bake of a freeform canvas into concrete content fields, plus
 *  the canvas objects that have no slot here (kept for `stash.elements`). */
function unbake(elements: SlideElement[]): { fields: Record<string, unknown>; leftover: SlideElement[] } {
  const fields: Record<string, unknown> = {}
  const leftover: SlideElement[] = []

  const texts = elements.filter(isTextBox)
  if (texts[0]) fields.title = texts[0].content
  if (texts.length > 1) fields.content = texts.slice(1).map((b) => b.content).join('\n\n')

  const imgs = elements.filter(isImgBox)
  if (imgs.length === 1) {
    fields.image = imgs[0].src
    if (imgs[0].focus) fields.focus = imgs[0].focus
  } else if (imgs.length > 1) {
    // Each picture keeps its own pan/zoom and fit, so gallery → freeform →
    // gallery doesn't reset every cell. When they all agree on `contain`,
    // that's the gallery's own imageFit, not a per-picture override.
    const allContain = imgs.every((im) => im.fit === 'contain')
    if (allContain) fields.imageFit = 'contain'
    fields.items = imgs.map((im): GalleryItem => {
      const it: GalleryItem = { image: im.src! }
      if (im.focus) it.focus = im.focus
      if (!allContain && im.fit === 'contain') it.fit = 'contain'
      return it
    })
  }

  const vid = elements.find((e): e is VideoElement => e.type === 'video')
  if (vid) {
    fields.video = vid.video
    if (vid.poster) fields.poster = vid.poster
    if (vid.subtitles === true) fields.subtitles = true
    if (vid.muted === true) fields.muted = true
    if (vid.autoplay === false) fields.autoplay = false
  }
  const dia = elements.find((e): e is DiagramElement => e.type === 'diagram')
  if (dia) fields.code = dia.code

  // A canvas table un-bakes straight back into the `table` layout's own fields —
  // the round trip that makes table ⇄ freeform lossless.
  const tbl = elements.find((e): e is TableElement => e.type === 'table')
  if (tbl?.table) fields.table = tbl.table

  // Everything not consumed above (arrows, contentless shape boxes) is leftover.
  for (const e of elements) {
    if (isTextBox(e)) continue
    if (isImgBox(e)) continue
    if (e.type === 'video' && e === vid) continue
    if (e.type === 'diagram' && e === dia) continue
    if (e.type === 'table' && e === tbl) continue
    leftover.push(e)
  }
  return { fields, leftover }
}

/** Convert a slide to a different layout, mapping shared content and parking the
 *  rest in `stash` so the change is reversible. Returns a fresh slide. */
export function convertLayout(slide: Slide, to: LayoutId, opts?: BakeOptions): Slide {
  if (slide.layout === to) return slide

  const base: Slide = { layout: to }
  if (slide.group) base.group = slide.group
  if (slide.notes) base.notes = slide.notes

  // Canvas elements laid over a semantic layout (a QR code, an arrow, a label)
  // are free-positioned objects, not layout content — they belong to the slide
  // whatever its layout. They used to be ignored here, so any layout switch
  // silently deleted them: not stashed, gone. A freeform slide's elements are
  // different: they ARE its content, and un-bake below maps them into slots.
  const overlay = slide.layout === 'freeform' ? [] : (slide.elements ?? [])

  // → freeform: bake the visible fields into positioned elements, with the
  // overlay on top — exactly how the slide drew them (and how PPTX export
  // already combines the two). Keep any stash.
  if (to === 'freeform') {
    base.elements = [...bakeToElements(slide, opts), ...overlay]
    if (slide.stash && Object.keys(slide.stash).length) base.stash = { ...slide.stash }
    return base
  }

  // Build the pool of available concrete fields: previously-hidden stash first,
  // then the source's active content (which wins), plus a freeform un-bake.
  const pool: Record<string, unknown> = { ...(slide.stash ?? {}) }
  let leftover: SlideElement[] = Array.isArray(pool.elements) ? (pool.elements as SlideElement[]) : []
  delete pool.elements

  // Widgets (a timer) aren't layout content: they stay visible on the slide
  // whatever layout it becomes, instead of being parked out of sight.
  let widgets: SlideElement[] = []
  if (slide.layout === 'freeform') {
    const all = slide.elements ?? []
    widgets = all.filter((e) => e.type === 'widget')
    const ub = unbake(all.filter((e) => e.type !== 'widget'))
    Object.assign(pool, ub.fields)
    leftover = leftover.concat(ub.leftover)
  } else {
    const map = LAYOUT_FIELDS[slide.layout]
    for (const field of Object.values(map)) {
      if (field && nonEmpty(slide[field])) pool[field] = slide[field]
    }
    for (const m of MOD_FIELDS) if (slide[m] != null) pool[m] = slide[m]
  }

  // Fill the target layout's fields from the pool, slot by slot.
  const target = LAYOUT_FIELDS[to]
  const used = new Set<string>()
  for (const [slot, field] of Object.entries(target) as [Slot, string][]) {
    for (const cand of SLOT_CANDIDATES[slot]) {
      if (used.has(cand) || !nonEmpty(pool[cand])) continue
      base[field] = adaptValue(slot, cand, pool[cand])
      // A table feeding a text or gallery slot is a lossy projection — text
      // keeps only the text cells, gallery only the images. So it is NOT
      // consumed: it stays in the pool and gets stashed, and switching back
      // restores the whole table. (Consuming it silently dropped every image
      // cell on a table → text → table round trip.) The same goes for a
      // gallery or table seeding a single image: only the first picture shows.
      const lossy = (cand === 'table' && slot !== 'table') || (cand === 'items' && slot === 'image')
      if (!lossy) used.add(cand)
      // That first picture keeps its framing and link.
      if (slot === 'image' && cand === 'items') {
        const first = galleryFirst(pool.items)
        if (first?.focus && pool.focus == null) base.focus = first.focus
        if (first?.link && pool.imageLink == null && MOD_SUPPORT.imageLink.includes(to)) base.imageLink = first.link
      }
      break
    }
  }

  // Modifiers the target supports (and whose parent content came through) ride along.
  for (const m of MOD_FIELDS) {
    if (nonEmpty(pool[m]) && MOD_SUPPORT[m].includes(to)) {
      base[m] = pool[m]
      used.add(m)
    }
  }

  // Everything left over is parked in stash so the switch is reversible.
  const stash: Partial<Slide> = {}
  for (const [k, v] of Object.entries(pool)) {
    if (!used.has(k) && nonEmpty(v)) (stash as Record<string, unknown>)[k] = v
  }
  if (leftover.length) stash.elements = leftover
  if (Object.keys(stash).length) base.stash = stash

  // Overlay elements stay on the slide, in place — and so do widgets.
  if (overlay.length || widgets.length) base.elements = [...overlay, ...widgets]

  return base
}

function galleryFirst(items: unknown): GalleryItem | undefined {
  if (!Array.isArray(items)) return undefined
  const it = items.find((x) => (typeof x === 'string' ? x : (x as GalleryItem)?.image))
  return typeof it === 'string' ? { image: it } : (it as GalleryItem | undefined)
}

/** Coerce a pool value into the shape the target slot's field expects. */
function adaptValue(slot: Slot, fromField: string, value: unknown): unknown {
  // A gallery or table seeding the single image: its first picture.
  if (slot === 'image' && fromField === 'items') return galleryFirst(value)?.image
  if (slot === 'image' && fromField === 'table') {
    return tableShape(value as TableData).cells.find((c) => !c.covered && c.image)?.image
  }
  // A single image seeding a gallery or a table becomes a one-item list / cell.
  if (slot === 'gallery' && fromField === 'image' && typeof value === 'string') return [{ image: value } as GalleryItem]
  if (slot === 'table' && fromField === 'image' && typeof value === 'string') return { rows: [[{ image: value }]] } as TableData
  // Gallery items seeding a table: one row per item, image and link kept.
  if (slot === 'table' && fromField === 'items' && Array.isArray(value)) {
    return {
      rows: value.map((it) => {
        const g: GalleryItem = typeof it === 'string' ? { image: it } : (it as GalleryItem)
        return [g.link ? { image: g.image, link: g.link } : { image: g.image }]
      }),
    } as TableData
  }
  // A table seeding a gallery: only cells that hold a picture translate.
  if (slot === 'gallery' && fromField === 'table') {
    return tableShape(value as TableData)
      .cells.filter((c) => !c.covered && c.image)
      .map((c): GalleryItem => (c.link ? { image: c.image!, link: c.link } : { image: c.image! }))
  }
  // Text seeding a table: a Markdown pipe table becomes a real grid; otherwise
  // one cell per line, bullet markers dropped.
  if (slot === 'table' && fromField === 'content' && typeof value === 'string') return contentToTable(value)
  // A table seeding prose/lede: one bullet per text cell (images have no text form).
  if ((slot === 'prose' || slot === 'lede') && fromField === 'table') {
    return tableShape(value as TableData)
      .cells.filter((c) => !c.covered && !c.image && c.text?.trim())
      .map((c) => `- ${c.text}`)
      .join('\n')
  }
  return value
}

export type { Slot }
export { LAYOUT_FIELDS }
