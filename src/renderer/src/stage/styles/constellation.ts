import { DEFAULT_PALETTE } from '@shared/palette-defaults'
import type { Rect } from '@shared/screens'
import type { Palette, ShowOn, TimedLine } from '@shared/types'
import type { LyricsModel } from '../model'
import { setStyle } from '../style-cache'
import { FONT_STACK, clamp, easeOutCubic, hashSigned, lerp, rgba } from '../util'
import { gapDim, joinLines, lineState, seedOf, splitLines, wordInLine } from './common'
import type { FrameInfo, StageStyle } from './types'

/** A new constellation fades in, and the last one drifts away, over this long. */
const CHANGE_MS = 700
/** The path reaches the next star over this long after its word starts. */
const DRAW_MS = 260
/** A star lights up over this long. */
const LIGHT_MS = 200
const BACKGROUND_STARS = 160
/** The sky breathes over this period (ms); it is a fixed picture, so only its opacity moves. */
const SKY_BREATH_MS = 9000
/** Vertical centre of the constellation, as a share of the screen height. */
const CENTRE_Y: Record<ShowOn, number> = { lock: 0.6, always: 0.5 }

interface Star {
  x: number
  y: number
}

/** A line's stars, which side of each star its name goes, and how much names shrink to fit. */
interface Shape {
  stars: Star[]
  /** True when the name sits above its star (the star is a peak of the path). */
  above: boolean[]
  fit: number
}

/**
 * Names are this share of the screen height; the one being sung grows to `BIG_LABEL`. A
 * sung name keeps a size from how long its word was held: up to `HELD_GROWTH` larger for a
 * note of `HELD_MS` or more (still below `BIG_LABEL`, the size the spacing is measured at).
 */
const SMALL_LABEL = 0.03
const BIG_LABEL = 0.05
const HELD_GROWTH = 0.5
const HELD_MS = 900
/** Space kept between two neighbouring names, as a share of their size. */
const LABEL_GAP_EM = 1.8
/**
 * A constellation has at most this many stars per display: short lines sung close together
 * (at most `JOIN_GAP_MS` apart) share one, long lines become several.
 */
const STARS_PER_DISPLAY = 9
const JOIN_GAP_MS = 1500
/**
 * A constellation aims to cover at least this share of the room inside the margins, adding
 * at most `MAX_EXTRA_EM` (in name sizes) to each gap to get there: two stars are never
 * closer than their names need, nor much further.
 */
const MIN_SPAN = 0.7
const MAX_EXTRA_EM = 2.2
/** Names keep this share of a display's width clear inside each of its edges, the ones between displays too. */
const EDGE_MARGIN = 0.075
/**
 * The path wanders up and down by this share of the height, mostly at random around a gentle
 * swell; neighbours differ by at most `MAX_RISE_EM` name sizes. Each star also shifts sideways
 * by up to `SHIFT` of the spare space in its gaps, so names never get closer than they need.
 */
const WANDER = 0.17
const MAX_RISE_EM = 2.4
const SHIFT = 0.45

/** 0…1 from a signed hash, for stable per-star variation. */
const unit = (seed: number): number => (hashSigned(seed) + 1) / 2

/**
 * Constellation: every line is traced across the night sky, in constellations of at most
 * nine stars per display. Each word is a star laid out in a shape of its own; as it is sung its star
 * lights up with its name and the path draws on to it. Finished constellations drift away
 * as the next one appears. On several displays, each display gets an even share of the
 * stars, centred on it, and the path runs on from one display to the next.
 */
export function createConstellation(): StageStyle {
  let host: HTMLDivElement | null = null
  let sky: HTMLCanvasElement | null = null
  let canvas: HTMLCanvasElement | null = null
  let ctx: CanvasRenderingContext2D | null = null
  let model: LyricsModel | null = null
  let palette: Palette = { ...DEFAULT_PALETTE }
  let mode: ShowOn = 'lock'
  let viewW = 0
  let viewH = 0
  let skySignature = ''
  let lastSignature = ''
  const shapes = new Map<number, Shape>()
  /** Where stars may go: each display's part of the stage, left to right (the whole stage with one display). */
  let regions: Rect[] = []
  let regionsKey = ''
  /** The lyrics as given; `model` holds them split into constellations. */
  let lyrics: LyricsModel | null = null

  /**
   * Long lines become several constellations, so the stars keep room around their names;
   * several displays take more stars per line, a share on each.
   */
  function split(): void {
    // The widest display takes `STARS_PER_DISPLAY` stars, a narrower one fewer.
    const widest = Math.max(1, ...regions.map((r) => r.width))
    const max = Math.max(1, regions.reduce((sum, r) => sum + Math.round((STARS_PER_DISPLAY * r.width) / widest), 0))
    model = lyrics ? { ...lyrics, lines: splitLines(joinLines(lyrics.lines, max, JOIN_GAP_MS), max) } : null
    shapes.clear()
    lastSignature = ''
  }

  /**
   * Star positions for line `i`. The displays are laid side by side, left to right, as one
   * strip, and the line is centred on it with even gaps, so it fills every display alike; a
   * name never sits across the edge between two displays. Each star is as far from the next
   * as their names need at the size of the word being sung, so names never touch; a line too
   * long for the strip is squeezed, and the names shrink by the same factor (`fit`). The path wanders up and down in a stable way,
   * and each name goes on the open side of its star, away from the path.
   */
  function shape(i: number, line: TimedLine): Shape {
    let s = shapes.get(i)
    if (s) return s
    const size = viewH * BIG_LABEL
    ctx!.font = `700 ${Math.round(size)}px ${FONT_STACK}`
    const widths = line.words.map((w) => ctx!.measureText(w.text).width)
    const n = line.words.length
    // The displays side by side, left to right, less their margins, as one strip `length` long.
    const margin = (r: Rect): number => r.width * EDGE_MARGIN
    const starts: number[] = []
    let length = 0
    for (const r of regions) {
      starts.push(length)
      length += r.width - 2 * margin(r)
    }
    const gap = size * LABEL_GAP_EM
    const steps = widths.slice(0, -1).map((w, k) => (w + widths[k + 1]!) / 2 + gap)
    const natural = steps.reduce((sum, step) => sum + step, 0)
    // Too long for the strip: names and gaps shrink together.
    const ends = (widths[0]! + widths.at(-1)!) / 2
    const fit = Math.min(1, length / Math.max(1, natural + ends))
    // A short line gets the same extra space in every gap, capped so stars never drift apart.
    const extra = steps.length ? Math.min(size * MAX_EXTRA_EM, Math.max(0, (length * MIN_SPAN - natural * fit) / steps.length)) : 0
    // Each inner star also shifts sideways a little, within the spare space of its gaps.
    const even = [0]
    for (const step of steps) even.push(even.at(-1)! + step * fit + extra)
    const along = even.map((p, k) => (k > 0 && k < n - 1 ? p + hashSigned(seedOf(i, k, 5)) * extra * SHIFT : p))
    // Centred on the strip, names included; a name that would cross into the margins between
    // two displays moves (with the rest of the line) onto the next one. Twice, so the result
    // is centred again.
    let pos = along
    for (let pass = 0; pass < 2; pass++) {
      const span = pos.at(-1)! - pos[0]! + ends * fit
      let offset = (length - span) / 2 + (widths[0]! * fit) / 2 - pos[0]!
      pos = pos.map((p, k) => {
        const half = (widths[k]! * fit) / 2
        let x = p + offset
        for (const edge of starts.slice(1)) {
          if (x - half < edge && x + half > edge) {
            offset += edge + half - x
            x = edge + half
          }
        }
        return x
      })
    }
    const xs = pos.map((p) => {
      let g = 0
      while (g < regions.length - 1 && p >= starts[g + 1]!) g++
      return regions[g]!.x + margin(regions[g]!) + p - starts[g]!
    })
    const cy = viewH * CENTRE_Y[mode]
    const amp = viewH * WANDER
    const phase = hashSigned(seedOf(i, 0, 1)) * Math.PI
    const stars: Star[] = []
    xs.forEach((x, k) => {
      const u = n > 1 ? k / (n - 1) : 0.5
      const wander = cy + amp * (0.4 * Math.sin(u * Math.PI * 1.6 + phase) + 0.6 * hashSigned(seedOf(i, k, 3)))
      const prev = stars[k - 1]
      stars.push({ x, y: prev ? clamp(wander, prev.y - size * MAX_RISE_EM, prev.y + size * MAX_RISE_EM) : wander })
    })
    // Peaks of the path get their name above, dips below; a single star, above.
    const above = stars.map((star, k) => {
      const neighbours = [stars[k - 1], stars[k + 1]].filter((n): n is Star => !!n)
      return !neighbours.length || star.y <= neighbours.reduce((sum, n) => sum + n.y, 0) / neighbours.length
    })
    s = { stars, above, fit }
    shapes.set(i, s)
    return s
  }

  /** The background stars, painted once per size and palette. */
  function paintSky(dpr: number): void {
    const signature = `${viewW}x${viewH}|${dpr}|${palette.secondary}`
    if (!sky || signature === skySignature) return
    skySignature = signature
    sky.width = Math.round(viewW * dpr)
    sky.height = Math.round(viewH * dpr)
    const c = sky.getContext('2d')!
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    for (let s = 0; s < BACKGROUND_STARS; s++) {
      c.fillStyle = rgba(palette.secondary, 0.12 + 0.4 * unit(seedOf(s, 0, 14)))
      c.beginPath()
      c.arc(unit(seedOf(s, 0, 11)) * viewW, unit(seedOf(s, 0, 12)) * viewH, 0.6 + 0.9 * unit(seedOf(s, 0, 13)), 0, Math.PI * 2)
      c.fill()
    }
  }

  /** Draws line `i` at song time `t`, faded by `alpha` and lifted by `rise` pixels. */
  function drawLine(i: number, t: number, alpha: number, rise: number, preview: boolean): void {
    const c = ctx!
    const line = model!.lines[i]!
    if (!line.words.length || alpha <= 0.001) return
    const { stars: placed, above, fit } = shape(i, line)
    const stars = placed.map((s) => ({ x: s.x, y: s.y - rise }))
    const current = preview ? -1 : wordInLine(line, t)

    // The path, drawn on star by star.
    c.lineWidth = Math.max(1.2, viewH * 0.0018)
    c.strokeStyle = rgba(palette.lyric, 0.5 * alpha)
    c.beginPath()
    c.moveTo(stars[0]!.x, stars[0]!.y)
    for (let k = 1; k <= current; k++) {
      const p = easeOutCubic((t - line.words[k]!.start) / DRAW_MS)
      c.lineTo(lerp(stars[k - 1]!.x, stars[k]!.x, p), lerp(stars[k - 1]!.y, stars[k]!.y, p))
    }
    c.stroke()

    const small = viewH * SMALL_LABEL * fit
    const big = viewH * BIG_LABEL * fit
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    line.words.forEach((w, k) => {
      const s = stars[k]!
      const sung = k <= current
      const isCurrent = k === current
      const lit = isCurrent ? easeOutCubic((t - w.start) / LIGHT_MS) : sung ? 1 : 0
      const r = lerp(3, isCurrent ? 6 : 3.5, lit) * (viewH / 900)

      if (isCurrent) {
        const glow = c.createRadialGradient(s.x, s.y, 0, s.x, s.y, r * 6)
        glow.addColorStop(0, rgba(palette.highlight, 0.55 * alpha))
        glow.addColorStop(1, rgba(palette.highlight, 0))
        c.fillStyle = glow
        c.beginPath()
        c.arc(s.x, s.y, r * 6, 0, Math.PI * 2)
        c.fill()
      }
      // A soft point until sung (the whole shape shows ahead), then a bright one.
      c.fillStyle = sung ? rgba(isCurrent ? palette.highlightText : palette.lyric, alpha) : rgba(palette.secondary, 0.6 * alpha)
      c.beginPath()
      c.arc(s.x, s.y, r, 0, Math.PI * 2)
      c.fill()
      if (!sung) return

      // Its name, on the open side of the star.
      const held = small * (1 + HELD_GROWTH * clamp((w.end - w.start) / HELD_MS))
      const size = isCurrent ? lerp(held, big, lit) : held
      const y = s.y + (above[k] ? -1 : 1) * (r + size * 0.85)
      c.font = `${isCurrent ? 700 : 600} ${Math.round(size)}px ${FONT_STACK}`
      c.fillStyle = rgba(isCurrent ? palette.highlight : palette.lyric, (isCurrent ? 1 : 0.8) * alpha)
      c.fillText(w.text, s.x, y)
    })
  }

  return {
    // One sky across every display.
    spans: true,

    mount(root) {
      host = document.createElement('div')
      host.className = 'stage-layer'
      sky = document.createElement('canvas')
      sky.className = 'stage-layer'
      canvas = document.createElement('canvas')
      canvas.className = 'stage-layer'
      ctx = canvas.getContext('2d')
      host.append(sky, canvas)
      root.append(host)
    },

    setLyrics(next) {
      lyrics = next
      split()
    },

    setPalette(next) {
      palette = next
    },

    setMode(next) {
      if (next !== mode) shapes.clear()
      mode = next
    },

    frame({ songMs: t, wallMs, width: W, height: H, displays }: FrameInfo): boolean {
      if (!canvas || !ctx || !sky) return false
      const dpr = window.devicePixelRatio || 1
      if (W !== viewW || H !== viewH) {
        viewW = W
        viewH = H
        canvas.width = Math.round(W * dpr)
        canvas.height = Math.round(H * dpr)
        shapes.clear()
        lastSignature = ''
      }
      const next = displays ? [...displays].sort((a, b) => a.x - b.x || a.y - b.y) : [{ x: 0, y: 0, width: W, height: H }]
      const key = next.map((r) => `${r.x},${r.y},${r.width},${r.height}`).join('|')
      if (key !== regionsKey) {
        regionsKey = key
        regions = next
        split()
      }
      paintSky(dpr)

      const state = lineState(model, t)
      const lines = model?.lines ?? []
      const line = state ? lines[state.index] : undefined
      const dim = state && line && !state.preview ? gapDim(line, lines[state.index + 1], t) : 0
      // The sky breathes on the compositor; nothing is redrawn for it.
      const breath = 0.75 + 0.25 * Math.sin((2 * Math.PI * wallMs) / SKY_BREATH_MS)
      setStyle(sky, 'opacity', (breath * (1 - 0.4 * dim)).toFixed(2))

      const change = !state || !line ? 0 : state.preview ? state.previewFade : easeOutCubic((t - line.start) / CHANGE_MS)
      const current = state && line && !state.preview ? wordInLine(line, t) : -1
      const since = current >= 0 ? t - line!.words[current]!.start : Number.POSITIVE_INFINITY

      // Quantised so a finished constellation stops redrawing every frame.
      const q = (v: number): number => Math.round(clamp(v) * 60)
      const signature = [state?.index ?? -1, state?.preview, current, q(since / DRAW_MS), q(since / LIGHT_MS), q(change), q(dim),
        palette.lyric, palette.highlight, palette.highlightText, palette.secondary, W, H].join('|')
      if (signature === lastSignature) return false
      lastSignature = signature

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, W, H)
      if (state && line) {
        // The previous constellation drifts up and away while the new one appears.
        if (!state.preview && state.index > 0 && change < 1) {
          // Gone a third of the way through, so it never sits behind the new line.
          drawLine(state.index - 1, Number.POSITIVE_INFINITY, 1 - clamp(change * 3), change * H * 0.15, false)
        }
        drawLine(state.index, t, change * (1 - 0.55 * dim), (1 - change) * -H * 0.04, state.preview)
      }
      return true
    },

    destroy() {
      host?.remove()
      host = null
      sky = null
      canvas = null
      ctx = null
      shapes.clear()
    }
  }
}
