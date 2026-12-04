import '../css/stage.css'
import { DEFAULT_PALETTE } from '@shared/palette-defaults'
import type { StageState } from '@shared/ipc'
import { sceneArea, type Rect, type SceneLayout } from '@shared/screens'
import type { Palette, ShowOn, StyleId } from '@shared/types'
import { SongClock } from './clock'
import { LockClock } from './lock-clock'
import { buildModel, msUntilNextWord, type LyricsModel } from './model'
import { createStyle } from './styles/registry'
import type { StageStyle } from './styles/types'

const api = window.lyricsApp.stage
const root = document.getElementById('stage')!
const clock = new SongClock()
const lockClock = new LockClock(document.body)

let style: StageStyle | null = null
let styleId: StyleId | null = null
let model: LyricsModel | null = null
let lyricsSignature = ''
let palette: Palette = { ...DEFAULT_PALETTE }
let mode: ShowOn = 'lock'
let snapshotMode = false
let loopRunning = false
let pendingState: StageState | null = null
/** Set with "Both Displays": every display, and which one this window covers. */
let layout: SceneLayout | null = null
/** With "Both Displays": the stage's rectangle among the displays (the whole scene, or the main display). */
let scene: Rect | null = null
/** With "Both Displays": a style that does not span shows on the main display only. */
let waiting = false

// Text is measured on a canvas, so the bundled font must be ready before the first layout.
const fontsReady = Promise.all([
  document.fonts.load('700 100px "Inter Variable"'),
  document.fonts.load('600 100px "Inter Variable"')
]).then(
  () => undefined,
  () => undefined
)

function signature(state: StageState): string {
  const l = state.lyrics
  if (!l) return `${state.track?.key ?? ''}|none`
  const last = l.lines.at(-1)
  return `${state.track?.key ?? ''}|${l.lines.length}|${l.lines[0]?.start ?? 0}|${last?.end ?? 0}|${l.wordTiming}`
}

function applyPaletteVars(p: Palette): void {
  const s = document.documentElement.style
  s.setProperty('--lyric', p.lyric)
  s.setProperty('--highlight', p.highlight)
  s.setProperty('--highlight-text', p.highlightText)
  s.setProperty('--secondary', p.secondary)
}

function applyState(state: StageState): void {
  mode = state.config.mode
  document.body.dataset.mode = mode
  lockClock.setVisible(mode === 'lock')
  palette = state.config.palette
  layout = state.config.screens ?? null
  applyPaletteVars(palette)
  clock.setOffset(state.config.offsetMs)

  const sig = signature(state)
  const lyricsChanged = sig !== lyricsSignature
  if (lyricsChanged) {
    lyricsSignature = sig
    model = state.lyrics ? buildModel(state.lyrics) : null
  }

  if (state.config.style !== styleId || !style) {
    style?.destroy()
    style = createStyle(state.config.style)
    styleId = state.config.style
    style.mount(root)
    style.setLyrics(model)
  } else if (lyricsChanged) {
    style.setLyrics(model)
  }
  style.setMode(mode)
  style.setPalette(palette)
  placeStage()
  startLoop()
}

/**
 * Frames per second: full rate only while a word is popping in; the slow ambient drift
 * looks the same at a lower rate and costs a fraction of the power. The desktop overlay
 * is capped lower because Windows composites transparent full-screen windows expensively.
 */
const FRAME_RATE: Record<ShowOn, { busy: number; idle: number }> = {
  lock: { busy: 60, idle: 24 },
  always: { busy: 30, idle: 15 }
}

/**
 * "Both Displays": a style that spans gets one scene across every display (in the band they
 * can all show), moved so this window shows its own display's part. Any other style stays
 * on the main display; the other displays keep only their clock.
 */
function placeStage(): void {
  const own = layout?.rects[layout.index]
  waiting = !!layout && !style?.spans && layout.index !== layout.primary
  scene = !layout || !own ? null : style?.spans ? sceneArea(layout.rects) : own
  root.style.left = scene && own ? `${scene.x - own.x}px` : ''
  root.style.top = scene && own ? `${scene.y - own.y}px` : ''
  root.style.width = scene ? `${scene.width}px` : ''
  root.style.height = scene ? `${scene.height}px` : ''
  root.style.visibility = waiting ? 'hidden' : ''
}

/** Each display's part of a spanning stage (clipped to the band they share), or null. */
function displaysOnStage(): Rect[] | null {
  if (!layout || !scene || !style?.spans || layout.rects.length < 2) return null
  const area = scene
  return layout.rects.map((r) => {
    const top = Math.max(r.y, area.y)
    const bottom = Math.min(r.y + r.height, area.y + area.height)
    const left = Math.max(r.x, area.x)
    const right = Math.min(r.x + r.width, area.x + area.width)
    return { x: left - area.x, y: top - area.y, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
  })
}

function render(songMs: number, wallMs: number): boolean {
  if (waiting) {
    if (mode === 'lock') lockClock.update(Date.now())
    return false
  }
  const width = scene?.width ?? window.innerWidth
  const height = scene?.height ?? window.innerHeight
  const busy = style?.frame({ songMs, wallMs, width, height, displays: displaysOnStage() }) ?? false
  if (mode === 'lock') lockClock.update(Date.now())
  return busy
}

function loop(): void {
  if (snapshotMode) {
    loopRunning = false
    return
  }
  const started = performance.now()
  const songMs = clock.now(started, Date.now())
  const busy = render(songMs, started)
  const fps = FRAME_RATE[mode][busy ? 'busy' : 'idle']
  if (fps >= 60) {
    requestAnimationFrame(loop)
    return
  }
  // Wait out most of the frame budget, then align the next frame to vsync — but never
  // sleep through the start of the next word, or it would light up a frame late.
  let wait = 1000 / fps - (performance.now() - started) - 8
  if (model && clock.playing) wait = Math.min(wait, msUntilNextWord(model, songMs) - 12)
  setTimeout(() => requestAnimationFrame(loop), Math.max(0, wait))
}

function startLoop(): void {
  if (loopRunning || snapshotMode) return
  loopRunning = true
  requestAnimationFrame(loop)
}

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()))

api.onState((state) => {
  pendingState = state
  void fontsReady.then(() => {
    if (!pendingState) return
    const s = pendingState
    pendingState = null
    applyState(s)
  })
})

api.onAnchor((anchor) => {
  clock.setAnchor(anchor, performance.now(), Date.now())
  startLoop()
})

api.onSnapshot((req) => {
  snapshotMode = true
  void fontsReady.then(async () => {
    if (pendingState) {
      applyState(pendingState)
      pendingState = null
    }
    await style?.ready?.()
    render(req.songMs, req.wallMs)
    await nextFrame()
    await nextFrame()
    api.snapshotDone(req.id)
  })
})

// Lock mode: any real input closes the screen (the main process applies a grace period).
let travelled = 0
let lastMove: { x: number; y: number; at: number } | null = null
window.addEventListener('mousemove', (e) => {
  if (mode !== 'lock') return
  const from = lastMove
  if (from && e.timeStamp - from.at < 600) travelled += Math.hypot(e.screenX - from.x, e.screenY - from.y)
  else travelled = 0
  lastMove = { x: e.screenX, y: e.screenY, at: e.timeStamp }
  if (travelled > 12) {
    api.dismiss({
      kind: 'input',
      detail: `mousemove ${Math.round(travelled)}px (${from?.x},${from?.y})→(${e.screenX},${e.screenY}) trusted=${e.isTrusted}`
    })
    travelled = 0
  }
})
window.addEventListener('keydown', (e) => {
  if (mode !== 'lock') return
  if (e.key === 'Escape') api.dismiss({ kind: 'escape', detail: 'Esc' })
  else api.dismiss({ kind: 'input', detail: `keydown key=${e.key} repeat=${e.repeat} trusted=${e.isTrusted}` })
})
for (const type of ['mousedown', 'wheel', 'touchstart'] as const) {
  window.addEventListener(
    type,
    (e) => {
      if (mode === 'lock') api.dismiss({ kind: 'input', detail: `${type} trusted=${e.isTrusted}` })
    },
    { passive: true }
  )
}

// "Press Esc to close" fades in and out when a lyrics screen opens that only Esc closes.
const hint = document.createElement('div')
hint.className = 'stage-hint'
document.body.append(hint)
api.onSession(({ hint: text }) => {
  hint.classList.remove('show')
  if (!text) return
  hint.textContent = text
  void hint.offsetWidth // restart the fade animation
  hint.classList.add('show')
})
