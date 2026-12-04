import { DEFAULT_PALETTE } from '@shared/palette-defaults'
import type { Palette, ShowOn } from '@shared/types'
import type { LyricsModel } from '../model'
import { setStyle } from '../style-cache'
import { clamp, easeOutCubic, lerp, rgba } from '../util'
import { clockFade, gapDim, lineState, wordInLine, wordProgress } from './common'
import type { FrameInfo, StageStyle } from './types'

/** The scroll glides to the next line over this long. */
const GLIDE_MS = 650
/** The word being sung grows by this share and rises by this many em. */
const SWELL = 0.055
const RISE_EM = 0.045
const ATTACK_MS = 160
const RELEASE_MS = 500
/** Words held at least this long glow while they are sung. */
const LONG_NOTE_MS = 600
const ABOVE = 3
const BELOW = 5
/** Where the line being sung is centred, as a share of the screen height. */
const FOCUS_Y: Record<ShowOn, number> = { lock: 0.52, always: 0.42 }
/** Opacity of lines by distance from the one being sung. */
const DISTANCE_OPACITY = [1, 0.5, 0.32, 0.2, 0.12, 0.08]
const UPCOMING_ALPHA = 0.5

interface LineNode {
  root: HTMLDivElement
  words: HTMLSpanElement[]
}

/**
 * Lines: the classic karaoke sheet. Whole lines scroll smoothly upward; the word being
 * sung fills with colour from left to right, swells a little and glows on long notes.
 * Lines further from the one being sung shrink, fade and blur.
 */
export function createLines(): StageStyle {
  let track: HTMLDivElement | null = null
  let model: LyricsModel | null = null
  let palette: Palette = { ...DEFAULT_PALETTE }
  let mode: ShowOn = 'lock'
  let viewW = 0
  let viewH = 0
  let nodes: LineNode[] = []
  /** Centre of each line inside the track, measured once per layout. */
  let centres: number[] = []

  function build(): void {
    if (!track) return
    track.replaceChildren()
    nodes = []
    centres = []
    if (!model || !viewW || !viewH) return
    const size = Math.round(Math.min(viewH * 0.06, viewW * 0.048))
    setStyle(track, 'font-size', `${size}px`)
    setStyle(track, 'width', `${Math.round(viewW * 0.8)}px`)
    setStyle(track, 'left', `${Math.round(viewW * 0.1)}px`)
    for (const line of model.lines) {
      const root = document.createElement('div')
      root.className = 'lines-line'
      const words: HTMLSpanElement[] = []
      if (!line.words.length) {
        const rest = document.createElement('span')
        rest.className = 'lines-word lines-rest'
        rest.textContent = '• • •'
        root.append(rest)
      }
      line.words.forEach((w, i) => {
        if (i > 0) root.append(' ')
        const span = document.createElement('span')
        span.className = 'lines-word'
        span.textContent = w.text
        root.append(span)
        words.push(span)
      })
      track.append(root)
      nodes.push({ root, words })
    }
    // One layout pass: where every line sits in the flow.
    centres = nodes.map((n) => n.root.offsetTop + n.root.offsetHeight / 2)
  }

  return {
    mount(root) {
      track = document.createElement('div')
      track.className = 'lines-track'
      root.append(track)
    },

    setLyrics(next) {
      model = next
      build()
    },

    setPalette(next) {
      palette = next
    },

    setMode(next) {
      mode = next
    },

    frame({ songMs: t, width: W, height: H }: FrameInfo): boolean {
      if (!track) return false
      if (W !== viewW || H !== viewH) {
        viewW = W
        viewH = H
        build()
      }
      const state = lineState(model, t)
      if (!state || !model || !nodes.length) {
        setStyle(track, 'opacity', '0')
        return false
      }
      setStyle(track, 'opacity', state.previewFade.toFixed(3))

      const lines = model.lines
      const a = state.index
      const line = lines[a]!
      const since = t - line.start
      const glide = state.preview || a === 0 ? 1 : easeOutCubic(since / GLIDE_MS)
      const scroll = lerp(centres[Math.max(0, a - 1)]!, centres[a]!, glide)
      const focusY = H * FOCUS_Y[mode]
      setStyle(track, 'transform', `translate3d(0, ${(focusY - scroll).toFixed(1)}px, 0)`)

      const dim = state.preview ? 0 : gapDim(line, lines[a + 1], t)
      let busy = glide < 1
      nodes.forEach((n, i) => {
        const d = i - a
        if (d < -ABOVE || d > BELOW) {
          setStyle(n.root, 'visibility', 'hidden')
          return
        }
        setStyle(n.root, 'visibility', 'visible')
        // The line being sung grows in as the scroll arrives; the one before shrinks away.
        const focus = d === 0 ? glide : d === -1 ? 1 - glide : 0
        const step = Math.min(DISTANCE_OPACITY.length - 1, Math.abs(d))
        let opacity = lerp(DISTANCE_OPACITY[step]!, 1, focus) * (1 - 0.6 * dim * (d === 0 ? 1 : 0.5))
        opacity *= clockFade(mode, focusY + centres[i]! - scroll, H)
        const scale = lerp(0.88, 1, focus)
        // Lines two or more away from the one being sung go soft.
        const blur = Math.max(0, Math.abs(d) - 1) * 1.1
        setStyle(n.root, 'opacity', opacity.toFixed(3))
        setStyle(n.root, 'transform', `scale(${scale.toFixed(4)})`)
        setStyle(n.root, 'filter', blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : 'none')

        const lineWords = lines[i]!.words
        const current = d === 0 && !state.preview ? wordInLine(lines[i]!, t) : -1
        n.words.forEach((span, k) => {
          const w = lineWords[k]!
          let color = d < 0 || (d === 0 && k < current) ? palette.lyric : rgba(palette.secondary, UPCOMING_ALPHA)
          let fill = 'none'
          let transform = 'none'
          let shadow = 'none'
          if (d === 0 && k === current) {
            const p = wordProgress(w, t)
            const pct = (p * 100).toFixed(1)
            fill = `linear-gradient(90deg, ${palette.lyric} ${pct}%, ${rgba(palette.secondary, UPCOMING_ALPHA)} ${pct}%)`
            color = 'transparent'
            if (p >= 1) {
              fill = 'none'
              color = palette.lyric
            }
            const pulse = clamp((t - w.start) / ATTACK_MS) * (1 - clamp((t - w.end) / RELEASE_MS))
            transform = `translateY(${(-RISE_EM * pulse).toFixed(4)}em) scale(${(1 + SWELL * pulse).toFixed(4)})`
            if (w.end - w.start >= LONG_NOTE_MS) shadow = `0 0 0.35em ${rgba(palette.highlight, 0.75 * pulse)}`
            // Full frame rate only while the word swells in; the fill and release read fine at the idle rate.
            if (t - w.start < ATTACK_MS) busy = true
          } else if (d === 0 && k > current) {
            color = rgba(palette.secondary, UPCOMING_ALPHA)
          }
          setStyle(span, 'color', color)
          setStyle(span, 'background-image', fill)
          setStyle(span, 'transform', transform)
          setStyle(span, 'text-shadow', shadow)
        })
      })
      return busy || (dim > 0.001 && dim < 0.999) || (state.preview && state.previewFade < 1)
    },

    destroy() {
      track?.remove()
      track = null
      nodes = []
    }
  }
}
