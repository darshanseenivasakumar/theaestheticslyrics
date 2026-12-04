import { DEFAULT_PALETTE } from '@shared/palette-defaults'
import type { Palette, ShowOn } from '@shared/types'
import { inlineIconHtml } from '../icons/resolve'
import type { LyricsModel } from '../model'
import { setStyle } from '../style-cache'
import { clamp, easeOutBack, easeOutCubic, rgba } from '../util'
import { clockFade, lineState, wordInLine } from './common'
import type { FrameInfo, StageStyle } from './types'

/** Bubbles kept on screen, the newest included. */
const HISTORY = 7
const GAP_EM = 0.42
const POP_MS = 380
const LIFT_MS = 380
/** The "typing…" bubble shows this long before a line, when there is room for it. */
const TYPING_MS = 1400
const MIN_TYPING_MS = 500
/** A pause this long between lines hands the thread to the other side. */
const TURN_GAP_MS = 2500
/** On several displays, a side also hands over after this many lines, so every display gets its turn. */
const BLOCK_LINES = 4
/** Bottom edge of the newest bubble, as a share of the screen height. */
const BOTTOM_Y: Record<ShowOn, number> = { lock: 0.86, always: 0.8 }

interface Bubble {
  root: HTMLDivElement
  words: HTMLSpanElement[]
  height: number
}

/**
 * Messages: the song as a chat. Every line arrives as a bubble that pops in at the bottom
 * and lifts the conversation up; a "typing…" bubble announces the next line. The thread
 * changes sides after each pause, like a reply. On several displays the conversation
 * stretches from the left display (received lines) to the right one (sent lines), which take
 * turns by blocks and rise together. `withIcons` adds the Visual icons after the words that have one,
 * like emoji in a text message.
 */
export function createMessages(withIcons: boolean): StageStyle {
  let thread: HTMLDivElement | null = null
  let typingEl: HTMLDivElement | null = null
  let model: LyricsModel | null = null
  let palette: Palette = { ...DEFAULT_PALETTE }
  let mode: ShowOn = 'lock'
  /** Sides on one display: the thread changes sides after each pause. */
  let pauseSides: ('in' | 'out')[] = []
  /** Sides on several displays: blocks that also end after `BLOCK_LINES` lines. */
  let blockSides: ('in' | 'out')[] = []
  /** Several displays: received blocks on the left one, sent blocks on the right one. */
  let spread = false
  let layoutKey = ''
  let typingH = 0
  const bubbles = new Map<number, Bubble>()

  const side = (i: number): 'in' | 'out' => (spread ? blockSides : pauseSides)[i]!

  const clear = (): void => {
    for (const b of bubbles.values()) b.root.remove()
    bubbles.clear()
  }

  function bubble(i: number): Bubble {
    let b = bubbles.get(i)
    if (b) return b
    const line = model!.lines[i]!
    const root = document.createElement('div')
    root.className = `msg-bubble msg-${side(i)}`
    const words: HTMLSpanElement[] = []
    if (!line.words.length) root.textContent = '♪'
    line.words.forEach((w, k) => {
      if (k > 0) root.append(' ')
      const span = document.createElement('span')
      span.textContent = w.text
      // Inside the word's span, so the icon follows its colour and its sung/unsung opacity.
      if (withIcons) span.insertAdjacentHTML('beforeend', inlineIconHtml(w.text))
      root.append(span)
      words.push(span)
    })
    thread!.append(root)
    b = { root, words, height: root.offsetHeight }
    bubbles.set(i, b)
    return b
  }

  /** When the typing bubble for line `i` shows, or null when the previous line leaves no room. */
  function typingStart(i: number): number | null {
    const line = model!.lines[i]!
    const from = Math.max(line.start - TYPING_MS, i > 0 ? model!.lines[i - 1]!.start + POP_MS : -Infinity)
    return line.start - from >= MIN_TYPING_MS ? from : null
  }

  return {
    // On several displays, received lines go on the left display and sent lines on the right one.
    spans: true,

    mount(root) {
      thread = document.createElement('div')
      thread.className = 'msg-thread'
      typingEl = document.createElement('div')
      typingEl.className = 'msg-bubble msg-typing'
      typingEl.innerHTML = '<i></i><i></i><i></i>'
      thread.append(typingEl)
      root.append(thread)
    },

    setLyrics(next) {
      clear()
      model = next
      pauseSides = []
      blockSides = []
      let run = 0
      const flip = (s: 'in' | 'out'): 'in' | 'out' => (s === 'in' ? 'out' : 'in')
      next?.lines.forEach((line, i) => {
        const prev = next.lines[i - 1]
        const pause = prev ? line.start - prev.end > TURN_GAP_MS : false
        pauseSides.push(i === 0 ? 'in' : pause ? flip(pauseSides[i - 1]!) : pauseSides[i - 1]!)
        run = i === 0 || pause || run >= BLOCK_LINES ? 1 : run + 1
        blockSides.push(i === 0 ? 'in' : run === 1 ? flip(blockSides[i - 1]!) : blockSides[i - 1]!)
      })
    },

    setPalette(next) {
      palette = next
    },

    setMode(next) {
      mode = next
    },

    frame({ songMs: t, wallMs, width: W, height: H, displays }: FrameInfo): boolean {
      if (!thread || !typingEl) return false
      const key = `${W}x${H}|${(displays ?? []).map((r) => `${r.x},${r.y},${r.width},${r.height}`).join('|')}`
      if (key !== layoutKey) {
        layoutKey = key
        clear()
        const sorted = displays && displays.length > 1 ? [...displays].sort((a, b) => a.x - b.x || a.y - b.y) : null
        spread = !!sorted
        // One display: a centred column. Several: from the left display's left side to the right one's right side.
        const first = sorted?.[0]
        const last = sorted?.at(-1)
        const narrowest = sorted ? Math.min(...sorted.map((r) => r.width)) : W
        const left = first ? first.x + first.width * 0.08 : (W - Math.min(W * 0.62, H * 1.1)) / 2
        const right = last ? last.x + last.width * 0.92 : W - left
        setStyle(thread, 'font-size', `${Math.round(Math.min(H * 0.036, narrowest * 0.028))}px`)
        setStyle(thread, 'left', `${Math.round(left)}px`)
        setStyle(thread, 'width', `${Math.round(right - left)}px`)
        // A bubble never reaches past the middle of its own display.
        setStyle(thread, '--bubble-max', sorted ? `${Math.round(narrowest * 0.6)}px` : '78%')
        typingH = typingEl.offsetHeight
      }
      const state = lineState(model, t)
      if (!state || !model) {
        setStyle(thread, 'opacity', '0')
        return false
      }
      setStyle(thread, 'opacity', '1')

      const lines = model.lines
      const shownUpTo = state.preview ? -1 : state.index
      const next = shownUpTo + 1 < lines.length ? shownUpTo + 1 : -1
      const typingFrom = next >= 0 ? typingStart(next) : null
      const typing = typingFrom !== null && t >= typingFrom && t < lines[next]!.start

      const em = Number.parseFloat(thread.style.fontSize) || 16
      const gap = GAP_EM * em
      const bottom = H * BOTTOM_Y[mode]

      // Newest first: the typing bubble (if any), then the sung lines.
      let lift = 0
      let pop = 1
      let busy = false
      if (typing) {
        const e = easeOutCubic((t - typingFrom!) / LIFT_MS)
        lift = (1 - e) * (typingH + gap)
        pop = easeOutBack((t - typingFrom!) / POP_MS)
        busy = e < 1
      } else if (shownUpTo >= 0) {
        const line = lines[shownUpTo]!
        const e = easeOutCubic((t - line.start) / LIFT_MS)
        const had = typingStart(shownUpTo) !== null ? typingH + gap : 0
        lift = (1 - e) * (bubble(shownUpTo).height + gap - had)
        pop = easeOutBack((t - line.start) / POP_MS)
        busy = e < 1
      }

      let y = bottom
      if (typing) {
        const nextSide = side(next)
        const cls = `msg-bubble msg-typing msg-${nextSide}`
        if (typingEl.className !== cls) typingEl.className = cls
        setStyle(typingEl, 'visibility', 'visible')
        setStyle(typingEl, 'transform', `translate3d(0, ${(y - typingH).toFixed(1)}px, 0) scale(${clamp(pop, 0, 1.2).toFixed(4)})`)
        setStyle(typingEl, 'background', nextSide === 'out' ? rgba(palette.highlight, 0.32) : rgba(palette.secondary, 0.16))
        // Three dots bounce in turn while the next line is "being written".
        typingEl.querySelectorAll('i').forEach((dot, k) => {
          const phase = Math.sin(((wallMs / 1000) * 2 * Math.PI) / 1.1 - k * 0.7)
          setStyle(dot as HTMLElement, 'transform', `translateY(${(-0.18 * Math.max(0, phase)).toFixed(3)}em)`)
          setStyle(dot as HTMLElement, 'background', palette.secondary)
        })
        y -= typingH + gap
      } else {
        setStyle(typingEl, 'visibility', 'hidden')
      }

      const keep = new Set<number>()
      for (let i = shownUpTo; i >= Math.max(0, shownUpTo - HISTORY + 1); i--) {
        const b = bubble(i)
        keep.add(i)
        const newest = i === shownUpTo && !typing
        const top = y - b.height + (newest ? 0 : lift)
        const scale = newest ? clamp(pop, 0, 1.2) : 1
        const age = shownUpTo - i
        const opacity = Math.max(0.25, 1 - 0.11 * age) * clockFade(mode, top, H)
        setStyle(b.root, 'transform', `translate3d(0, ${top.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`)
        setStyle(b.root, 'opacity', opacity.toFixed(3))

        const live = i === shownUpTo
        const out = side(i) === 'out'
        setStyle(b.root, 'background', live ? palette.highlight : out ? rgba(palette.highlight, 0.3) : rgba(palette.secondary, 0.14))
        setStyle(b.root, 'color', live ? palette.highlightText : out ? palette.highlightText : palette.secondary)
        const current = live ? wordInLine(lines[i]!, t) : Number.POSITIVE_INFINITY
        b.words.forEach((span, k) => setStyle(span, 'opacity', k <= current ? '1' : '0.5'))
        y -= b.height + gap
      }
      for (const [i, b] of bubbles) {
        if (!keep.has(i)) {
          b.root.remove()
          bubbles.delete(i)
        }
      }
      return busy || typing
    },

    destroy() {
      clear()
      thread?.remove()
      thread = null
      typingEl = null
    }
  }
}
