import { DEFAULT_PALETTE } from '@shared/palette-defaults'
import type { Rect } from '@shared/screens'
import type { Palette, ShowOn, TimedLine } from '@shared/types'
import type { LyricsModel } from '../model'
import { setStyle } from '../style-cache'
import { FONT_STACK, clamp, easeOutCubic, rgba } from '../util'
import { clockFade, decoy, gapDim, lineState, seedOf } from './common'
import type { FrameInfo, StageStyle } from './types'

const WEIGHT = 800
/** Decoy words a reel rolls through before it lands on the real one. */
const DECOYS = 7
const CELL_EM = 1.22
const PAD_X_EM = 0.22
const GAP_EM = 0.24
const ROW_GAP_EM = 0.28
const MIN_SPIN_MS = 260
const MAX_SPIN_MS = 560
/** The reel overshoots the real word by this many cells, then settles back. */
const OVERSHOOT = 0.16
const FLASH_MS = 450
const CHANGE_MS = 360
/** Vertical centre of the reels, as a share of the screen height. */
const CENTRE_Y: Record<ShowOn, number> = { lock: 0.62, always: 0.5 }

interface Cell {
  root: HTMLDivElement
  strip: HTMLDivElement
  real: HTMLDivElement
  x: number
  y: number
}

interface LineLayout {
  size: number
  cells: Cell[]
}

/** Reel travel in cells for spin progress `p`: fast start, a small overshoot past the word, settle. */
function reel(p: number): number {
  if (p <= 0) return 0
  if (p >= 1) return DECOYS
  if (p < 0.78) return (DECOYS + OVERSHOOT) * easeOutCubic(p / 0.78)
  return DECOYS + OVERSHOOT * (1 - easeOutCubic((p - 0.78) / 0.22))
}

/**
 * Slot: every line is a row of slot-machine reels. Each word's reel spins through decoy
 * words and locks onto the real one the moment it is sung, with a flash; the finished
 * row lifts away as the next line's empty reels drop in.
 */
export function createSlot(): StageStyle {
  let layer: HTMLDivElement | null = null
  let model: LyricsModel | null = null
  let palette: Palette = { ...DEFAULT_PALETTE }
  let mode: ShowOn = 'lock'
  let viewW = 0
  let viewH = 0
  let songWords: string[] = []
  /** Where reels may go: each display's part of the stage, left to right (the whole stage with one display). */
  let regions: Rect[] = []
  let regionsKey = ''
  const layouts = new Map<number, LineLayout>()
  const ctx = document.createElement('canvas').getContext('2d')!

  const drop = (i: number): void => {
    for (const c of layouts.get(i)?.cells ?? []) c.root.remove()
    layouts.delete(i)
  }
  const clear = (): void => {
    for (const i of [...layouts.keys()]) drop(i)
  }

  /** Wraps reels (by index) into rows no wider than `maxW` at font size `size`. */
  function wrap(group: number[], units: number[], size: number, maxW: number): number[][] {
    const rows: number[][] = [[]]
    let used = 0
    for (const k of group) {
      const w = units[k]! * size
      const row = rows.at(-1)!
      if (row.length && used + GAP_EM * size + w > maxW) {
        rows.push([k])
        used = w
      } else {
        used += (row.length ? GAP_EM * size : 0) + w
        row.push(k)
      }
    }
    return rows
  }

  /**
   * Lays the line's reels out: one balanced group of words per display (left to right), each
   * wrapped into rows centred on its own display, so no word ever straddles two displays.
   * The type shrinks until every group fits in three rows.
   */
  function layout(i: number, line: TimedLine): LineLayout {
    let l = layouts.get(i)
    if (l) return l
    ctx.font = `${WEIGHT} 100px ${FONT_STACK}`
    const units = line.words.map((w) => ctx.measureText(w.text).width / 100 + 2 * PAD_X_EM)
    const count = Math.max(1, Math.min(regions.length, line.words.length))
    const share = line.words.length / count
    const groups = Array.from({ length: count }, (_, g) =>
      line.words.map((_, k) => k).slice(Math.ceil(g * share), Math.ceil((g + 1) * share))
    )
    let size = Math.min(viewH * 0.1, ...regions.slice(0, count).map((r) => r.width * 0.08))
    let rowsByGroup: number[][][] = []
    for (let attempt = 0; attempt < 8; attempt++) {
      rowsByGroup = groups.map((g, n) => wrap(g, units, size, regions[n]!.width * 0.86))
      const fits = rowsByGroup.every((rows, n) => rows.length <= 3 && rows.flat().every((k) => units[k]! * size <= regions[n]!.width * 0.86))
      if (fits) break
      size *= 0.86
    }

    const rowH = CELL_EM * size
    const cells: Cell[] = []
    rowsByGroup.forEach((rows, n) => {
      const region = regions[n]!
      const totalH = rows.length * rowH + (rows.length - 1) * ROW_GAP_EM * size
      const top = region.y + region.height * CENTRE_Y[mode] - totalH / 2
      rows.forEach((row, r) => {
        const width = row.reduce((sum, k, j) => sum + units[k]! * size + (j ? GAP_EM * size : 0), 0)
        let x = region.x + (region.width - width) / 2
        for (const k of row) {
          const word = line.words[k]!
          const root = document.createElement('div')
          root.className = 'slot-cell'
          root.style.fontSize = `${size}px`
          root.style.width = `${(units[k]! * size).toFixed(1)}px`
          const strip = document.createElement('div')
          strip.className = 'slot-strip'
          for (let d = 0; d < DECOYS; d++) {
            const fake = document.createElement('div')
            fake.className = 'slot-face slot-decoy'
            fake.textContent = decoy(word.text, songWords, seedOf(i, k, d))
            strip.append(fake)
          }
          const real = document.createElement('div')
          real.className = 'slot-face'
          real.textContent = word.text
          strip.append(real)
          root.append(strip)
          layer!.append(root)
          cells[k] = { root, strip, real, x, y: top + r * (rowH + ROW_GAP_EM * size) }
          x += units[k]! * size + GAP_EM * size
        }
      })
    })
    l = { size, cells }
    layouts.set(i, l)
    return l
  }

  /** Places line `i` at song time `t`, faded by `alpha` and moved by `dy` pixels. */
  function place(i: number, t: number, alpha: number, dy: number, preview: boolean): boolean {
    const line = model!.lines[i]!
    if (!line.words.length) return false
    const l = layout(i, line)
    let busy = false
    line.words.forEach((w, k) => {
      const c = l.cells[k]!
      const spin = Math.min(MAX_SPIN_MS, Math.max(MIN_SPIN_MS, (w.end - w.start) * 0.9))
      const p = preview ? 0 : clamp((t - w.start) / spin)
      if (p > 0 && p < 1) busy = true
      const started = !preview && t >= w.start
      const travel = reel(p)
      // Motion blur while the reel is moving fast.
      const speed = p > 0 && p < 0.78 ? 1 - p / 0.78 : 0
      setStyle(c.strip, 'transform', `translate3d(0, ${(-travel * CELL_EM).toFixed(4)}em, 0)`)
      setStyle(c.strip, 'filter', speed > 0.05 ? `blur(${(speed * 0.05 * l.size).toFixed(2)}px)` : 'none')
      setStyle(c.strip, 'opacity', started ? '1' : '0')

      const flash = started ? 1 - clamp((t - w.start - spin * 0.6) / FLASH_MS) : 0
      if (flash > 0 && flash < 1) busy = true
      const current = started && (k === line.words.length - 1 || t < line.words[k + 1]!.start)
      setStyle(c.root, 'background', current ? rgba(palette.highlight, 0.25 + 0.55 * flash) : rgba(palette.secondary, started ? 0.06 : 0.1))
      setStyle(c.root, 'box-shadow', `inset 0 0 0 ${Math.max(1, l.size * 0.025).toFixed(1)}px ${rgba(current ? palette.highlight : palette.secondary, started ? 0.35 : 0.3)}`)
      setStyle(c.real, 'color', current ? palette.highlightText : palette.lyric)
      const opacity = alpha * clockFade(mode, c.y + dy, viewH)
      setStyle(c.root, 'opacity', opacity.toFixed(3))
      setStyle(c.root, 'transform', `translate3d(${c.x.toFixed(1)}px, ${(c.y + dy).toFixed(1)}px, 0)`)
    })
    return busy
  }

  return {
    // On several displays, each display gets its share of the words.
    spans: true,

    mount(root) {
      layer = document.createElement('div')
      layer.className = 'stage-layer'
      root.append(layer)
    },

    setLyrics(next) {
      clear()
      model = next
      songWords = [...new Set(next?.words.map((w) => w.text) ?? [])]
    },

    setPalette(next) {
      palette = next
    },

    setMode(next) {
      if (next !== mode) clear()
      mode = next
    },

    frame({ songMs: t, width: W, height: H, displays }: FrameInfo): boolean {
      if (!layer) return false
      const next = displays ? [...displays].sort((a, b) => a.x - b.x || a.y - b.y) : [{ x: 0, y: 0, width: W, height: H }]
      const key = `${W}x${H}|${next.map((r) => `${r.x},${r.y},${r.width},${r.height}`).join('|')}`
      if (key !== regionsKey) {
        regionsKey = key
        regions = next
        viewW = W
        viewH = H
        clear()
      }
      const state = lineState(model, t)
      if (!state || !model) {
        clear()
        return false
      }
      const lines = model.lines
      const a = state.index
      const line = lines[a]!
      const keep = new Set<number>([a])
      const change = state.preview ? 1 : easeOutCubic((t - line.start) / CHANGE_MS)
      let busy = change < 1 || (state.preview && state.previewFade < 1)
      const dim = state.preview ? 0 : gapDim(line, lines[a + 1], t)
      if (dim > 0.001 && dim < 0.999) busy = true

      // The finished row lifts away while the new row's reels drop in.
      if (!state.preview && a > 0 && change < 1) {
        keep.add(a - 1)
        place(a - 1, Number.POSITIVE_INFINITY, 1 - change, -change * H * 0.12, false)
      }
      const alpha = (state.preview ? state.previewFade : change) * (1 - 0.6 * dim)
      busy = place(a, t, alpha, (1 - change) * H * 0.05, state.preview) || busy

      for (const i of [...layouts.keys()]) if (!keep.has(i)) drop(i)
      return busy
    },

    destroy() {
      clear()
      layer?.remove()
      layer = null
    }
  }
}
