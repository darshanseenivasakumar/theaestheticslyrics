import type { ShowOn, TimedLine } from '@shared/types'
import { shipScale } from '../emphasis'
import { inlineIconHtml } from '../icons/resolve'
import type { LyricsModel } from '../model'
import { setStyle } from '../style-cache'
import { clamp, easeOutCubic } from '../util'
import { clockFade, escapeHtml, lineState } from './common'
import type { FrameInfo, StageStyle } from './types'

/** Rows kept on screen, the line being typed included. */
const ROWS = 9
const ROW_EM = 1.55
const SCROLL_MS = 220
/** A word types out over this share of its sung length (so it is complete before the next starts). */
const TYPE_SHARE = 0.7
const MIN_TYPE_MS = 90
/** An instrumental gap this long after a line gets a `// ♪` comment row. */
const COMMENT_AFTER_MS = 1500
const BLINK_MS = 530
/** Bottom edge of the editor, as a share of the screen height. */
const BOTTOM_Y: Record<ShowOn, number> = { lock: 0.84, always: 0.74 }

type Kind = 'kw' | 'num' | 'word'

/** Glue words read as keywords, numbers as literals, the rest as identifiers. */
function kindOf(word: string): Kind {
  const bare = word.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, '')
  if (/^\p{N}+$/u.test(bare)) return 'num'
  return bare && shipScale(bare) <= 0.5 ? 'kw' : 'word'
}

/** One word as coloured spans: punctuation dimmed, the word coloured by its kind. */
function wordHtml(text: string, kind: Kind): string {
  const m = /^([^\p{L}\p{N}']*)(.*?)([^\p{L}\p{N}']*)$/u.exec(text)
  const [lead, core, tail] = m ? [m[1]!, m[2]!, m[3]!] : ['', text, '']
  const punct = (s: string): string => (s ? `<span class="code-punct">${escapeHtml(s)}</span>` : '')
  return `${punct(lead)}<span class="code-${kind}">${escapeHtml(core)}</span>${punct(tail)}`
}

/** A line typed up to song time `t` (all of it once sung); a word's icon follows it once it is typed. */
function typedHtml(line: TimedLine, t: number, withIcons: boolean): { html: string; typing: boolean } {
  let html = ''
  let typing = false
  for (const [i, w] of line.words.entries()) {
    if (t < w.start) break
    const chars = [...w.text]
    const span = Math.max(MIN_TYPE_MS, (w.end - w.start) * TYPE_SHARE)
    const shown = Math.ceil(chars.length * clamp((t - w.start) / span))
    if (shown < chars.length) typing = true
    html += (i > 0 ? ' ' : '') + wordHtml(chars.slice(0, shown).join(''), kindOf(w.text))
    const icon = withIcons && shown === chars.length ? inlineIconHtml(w.text) : ''
    if (icon) html += `<span class="code-icon">${icon}</span>`
  }
  return { html, typing }
}

const commentHtml = (text: string): string => `<span class="code-comment">${escapeHtml(text)}</span>`

interface Row {
  key: string
  number: number
  html: string
  cursor: boolean
}

/**
 * Code: the lyrics typed into an editor, letter by letter as they are sung, under a
 * blinking cursor. Small glue words colour like keywords; instrumental breaks become
 * `// ♪` comments. Earlier lines scroll up and fade like old code. `withIcons` adds the
 * Visual icons after the words that have one.
 */
export function createCode(withIcons: boolean): StageStyle {
  let editor: HTMLDivElement | null = null
  let model: LyricsModel | null = null
  let mode: ShowOn = 'lock'
  const rowEls = new Map<string, { root: HTMLDivElement; html: string }>()

  function rowEl(row: Row): HTMLDivElement {
    let r = rowEls.get(row.key)
    if (!r) {
      const root = document.createElement('div')
      root.className = 'code-row'
      editor!.append(root)
      r = { root, html: '' }
      rowEls.set(row.key, r)
    }
    const html = `<span class="code-gutter">${row.number}</span><span class="code-line">${row.html}${row.cursor ? '<span class="code-cursor"></span>' : ''}</span>`
    if (r.html !== html) {
      r.root.innerHTML = html
      r.html = html
    }
    return r.root
  }

  return {
    mount(root) {
      editor = document.createElement('div')
      editor.className = 'code-editor'
      root.append(editor)
    },

    setLyrics(next) {
      model = next
      for (const r of rowEls.values()) r.root.remove()
      rowEls.clear()
    },

    setPalette() {
      // Colours come from the palette CSS variables the stage sets.
    },

    setMode(next) {
      mode = next
    },

    frame({ songMs: t, wallMs, width: W, height: H }: FrameInfo): boolean {
      if (!editor) return false
      const state = lineState(model, t)
      if (!state || !model) {
        setStyle(editor, 'opacity', '0')
        return false
      }
      const size = Math.round(Math.min(H * 0.04, W * 0.026))
      setStyle(editor, 'font-size', `${size}px`)
      setStyle(editor, 'opacity', state.previewFade.toFixed(3))

      const lines = model.lines
      const a = state.index
      const rows: Row[] = []
      let typing = false
      // The lines up to the one being typed, each break as a comment row (one row per line).
      let number = Math.max(0, a - ROWS + 1)
      for (let i = number; i <= a; i++) {
        const line = lines[i]!
        number++
        if (!line.words.length) {
          rows.push({ key: `c${i}`, number, html: commentHtml('// ♪'), cursor: false })
          continue
        }
        // Earlier lines are complete; the line on screen types out (nothing yet during the preview).
        const typed = i < a ? typedHtml(line, Number.POSITIVE_INFINITY, withIcons) : state.preview ? { html: '', typing: false } : typedHtml(line, t, withIcons)
        if (i === a) typing = typed.typing
        rows.push({ key: `l${i}`, number, html: typed.html, cursor: false })
      }
      const line = lines[a]!
      const next = lines[a + 1]
      if (!state.preview && line.words.length && t - line.end > COMMENT_AFTER_MS && (!next || next.start - t > 300)) {
        const dots = '.'.repeat(Math.floor((t - line.end - COMMENT_AFTER_MS) / 450) % 4)
        number++
        rows.push({ key: `g${a}`, number, html: commentHtml(`// ♪${dots}`), cursor: false })
      }
      rows.at(-1)!.cursor = typing || Math.floor(wallMs / BLINK_MS) % 2 === 0

      const visible = rows.slice(-ROWS)
      const rowH = size * ROW_EM
      // The newest row scrolls in from below.
      const newest = visible.at(-1)!
      const newestStart = newest.key.startsWith('g') ? line.end + COMMENT_AFTER_MS : line.start
      const scroll = state.preview ? 0 : (1 - easeOutCubic((t - newestStart) / SCROLL_MS)) * rowH
      const bottom = H * BOTTOM_Y[mode]
      const left = Math.round(W * 0.1)
      setStyle(editor, 'left', `${left}px`)
      setStyle(editor, 'width', `${Math.round(W * 0.8)}px`)

      const keep = new Set<string>()
      visible.forEach((row, i) => {
        const age = visible.length - 1 - i
        const el = rowEl(row)
        keep.add(row.key)
        const y = bottom - (age + 1) * rowH + scroll
        const opacity = Math.max(0.22, 1 - 0.1 * age) * clockFade(mode, y, H)
        setStyle(el, 'transform', `translate3d(0, ${y.toFixed(1)}px, 0)`)
        setStyle(el, 'opacity', opacity.toFixed(3))
        el.classList.toggle('code-row-active', age === 0)
      })
      for (const [key, r] of rowEls) {
        if (!keep.has(key)) {
          r.root.remove()
          rowEls.delete(key)
        }
      }
      // Full frame rate only for the scroll: typing one letter at a time reads fine at the idle rate.
      return scroll > 0.5 || (state.preview && state.previewFade < 1)
    },

    destroy() {
      for (const r of rowEls.values()) r.root.remove()
      rowEls.clear()
      editor?.remove()
      editor = null
    }
  }
}
