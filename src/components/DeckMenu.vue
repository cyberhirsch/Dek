<script setup lang="ts">
import { ref } from 'vue'
import { listDecks, supportsFS, supportsDir } from '../api'
import type { DeckRef } from '../storage/types'
import type { RecentDeck } from '../storage/recent'
import type { ThemeId } from '../tokens'
import { canInstall, isInstalled, installApp } from '../pwa/install'

const props = defineProps<{ currentName: string; themeId?: ThemeId; recent?: RecentDeck[] }>()
const emit = defineEmits<{
  browse: [] //   open Dek's in-app deck browser
  'save-as': []
  new: []
  open: [file: string]
  'open-recent': [deck: RecentDeck]
  export: []
  import: [file: File]
  theme: [id: ThemeId]
}>()

const open = ref(false)
const importInput = ref<HTMLInputElement | null>(null)
function pickImport() {
  open.value = false
  importInput.value?.click()
}
function onImportPick(e: Event) {
  const input = e.target as HTMLInputElement
  const f = input.files?.[0]
  if (f) emit('import', f)
  input.value = ''
}
const decks = ref<DeckRef[]>([])
const fs = supportsFS()
const dir = supportsDir()

async function toggle() {
  open.value = !open.value
  if (open.value) {
    try {
      decks.value = await listDecks()
    } catch {
      decks.value = []
    }
  }
}
function openDeck() {
  open.value = false
  emit('browse')
}
function saveAs() {
  open.value = false
  emit('save-as')
}
function newDeck() {
  open.value = false
  emit('new')
}
function pick(file: string) {
  open.value = false
  emit('open', file)
}
function pickRecent(r: RecentDeck) {
  open.value = false
  emit('open-recent', r)
}
/** The open deck is the latest entry — marked, so the list also says where you
 *  are. Matched on the first entry only: a name alone can repeat across
 *  folders ("Week 01" in two courses), but the newest entry is the one just
 *  opened. */
const isCurrent = (i: number) => i === 0 && props.recent?.[0]?.name === props.currentName
/** Where a deck lives, for telling same-named decks apart. */
const where = (r: RecentDeck) => r.path.join(' / ')
function exportDeck() {
  open.value = false
  emit('export')
}
// Chrome offers its install prompt only after some use of the page (a click
// and about 30 s), so the item is always there; until the prompt is ready it
// says where the browser's own install command is.
const installHint = ref(false)
function install() {
  if (!canInstall.value) {
    installHint.value = true
    return
  }
  open.value = false
  void installApp()
}
function setTheme(id: ThemeId) {
  open.value = false
  emit('theme', id)
}
</script>

<template>
  <div class="dm">
    <button class="dm-trigger" title="Decks" @click="toggle">
      <span class="nm">{{ currentName || 'deck' }}</span>
      <span class="caret">▾</span>
    </button>

    <input ref="importInput" type="file" accept=".pptx,.pdf" style="display: none" @change="onImportPick" />

    <template v-if="open">
      <div class="dm-backdrop" @click="open = false" />
      <div class="dm-menu">
        <div class="dm-grp">
          <button v-if="dir" title="Open a deck from your decks folder — no file dialog" @click="openDeck">
            📂 Open deck…
          </button>
          <button @click="newDeck">＋ New deck…</button>
          <button @click="pickImport">↑ Import (PowerPoint / PDF)…</button>
          <button v-if="dir" title="Save this deck under a new name in your decks folder" @click="saveAs">
            💾 Save As…
          </button>
          <button @click="exportDeck">↓ Export (PDF / HTML / PPTX)…</button>
          <div v-if="isInstalled" class="dm-note">✓ Installed app: works offline</div>
          <template v-else>
            <button title="Install Dek as an app on this computer: its own window, and it works offline" @click="install">
              ⤓ Install Dek (works offline)
            </button>
            <div v-if="installHint && !canInstall" class="dm-note">
              The browser hasn't offered it yet. Use the install icon at the right end of the address bar, or Chrome's ⋮ menu → Cast, save and share → Install page as app (Edge: … → Apps → Install this site as an app). Firefox and Safari on a computer can't install it.
            </div>
          </template>
        </div>
        <div class="dm-grp">
          <div class="dm-lbl">Theme</div>
          <button :class="{ active: (themeId ?? 'default') === 'default' }" @click="setTheme('default')">
            ● Editorial Dark
          </button>
          <button :class="{ active: themeId === 'light' }" @click="setTheme('light')">○ Editorial Light</button>
        </div>
        <div v-if="recent?.length" class="dm-grp">
          <div class="dm-lbl">Recent</div>
          <button
            v-for="(r, i) in recent"
            :key="r.path.join('/') + '/' + r.file"
            class="dm-deck"
            :class="{ active: isCurrent(i) }"
            :title="[...r.path, r.file].join(' / ')"
            @click="pickRecent(r)"
          >
            <span class="dm-deck-name">{{ r.name }}</span>
            <span v-if="r.path.length" class="dm-deck-where">{{ where(r) }}</span>
          </button>
        </div>
        <!-- The folder's own deck list: only worth showing when it offers a
             choice — inside a .dek bundle it is just the deck already open. -->
        <div v-if="decks.length > 1" class="dm-grp">
          <div class="dm-lbl">Decks</div>
          <button v-for="d in decks" :key="d.file" class="dm-deck" @click="pick(d.file)">{{ d.name }}</button>
        </div>
        <div v-if="!fs" class="dm-note">
          Open / Save As need the File System Access API (a Chromium browser with it enabled).
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.dm {
  position: relative;
}
.dm-trigger {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 240px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: #e6ecf2;
  border-radius: 8px;
  padding: 5px 10px;
  cursor: pointer;
  font-family: 'JetBrains Mono', monospace;
  font-size: 12px;
}
.dm-trigger:hover {
  background: rgba(255, 255, 255, 0.1);
}
.dm-trigger .nm {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dm-trigger .caret {
  color: rgba(230, 236, 242, 0.5);
}
.dm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
}
.dm-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 91;
  min-width: 240px;
  max-height: 70vh;
  overflow-y: auto;
  background: rgba(18, 20, 24, 0.98);
  backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 12px;
  padding: 6px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
  font-family: 'JetBrains Mono', monospace;
}
.dm-grp {
  padding: 4px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
}
.dm-grp:last-child {
  border-bottom: none;
}
.dm-lbl {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 10px;
  color: rgba(230, 236, 242, 0.4);
  padding: 4px 8px;
}
.dm-menu button {
  display: block;
  width: 100%;
  text-align: left;
  background: transparent;
  border: none;
  color: #e6ecf2;
  border-radius: 7px;
  padding: 7px 9px;
  cursor: pointer;
  font-family: inherit;
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dm-menu button:hover {
  background: rgba(127, 199, 255, 0.12);
}
.dm-menu button.active {
  color: #7fc7ff;
}
/* A recent deck: its name, and beneath it the folder it lives in — the only
   way to tell two "Week 01"s from different courses apart. */
.dm-menu button.dm-deck {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.dm-deck-name,
.dm-deck-where {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.dm-deck-where {
  font-size: 10px;
  color: rgba(230, 236, 242, 0.45);
}
.dm-note {
  padding: 8px;
  font-size: 11px;
  color: rgba(230, 236, 242, 0.4);
}
</style>
