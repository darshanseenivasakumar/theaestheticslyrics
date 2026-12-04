import type { ShowOn, TimedLine, TimedWord } from '@shared/types'
import { activeLineIndex, type LyricsModel } from '../model'
import { clamp, hashSigned } from '../util'

/** The first line fades in this long before it is sung. */
export const PREVIEW_MS = 3000

/** Lock screen: content fades out between these heights (share of screen) as it nears the clock. */
const CLOCK_FADE_TOP = 0.17
const CLOCK_FADE_SPAN = 0.2

/** Opacity factor that dissolves content rising toward the lock-screen clock (1 elsewhere). */
export const clockFade = (mode: ShowOn, y: number, height: number): number =>
  mode === 'lock' ? clamp((y - height * CLOCK_FADE_TOP) / (height * CLOCK_FADE_SPAN)) : 1

export interface LineState {
  /** Line on screen: the line being sung, the last one sung through a gap, or the first in preview. */
  index: number
  /** True before the first line starts. */
  preview: boolean
  /** 0…1 fade-in of the first line during the preview; 1 otherwise. */
  previewFade: number
}

/** Which line is on screen at song time `t`; null when there is nothing to show yet. */
export function lineState(model: LyricsModel | null, t: number): LineState | null {
  const lines = model?.lines ?? []
  if (!lines.length) return null
  const index = activeLineIndex(model!, t)
  if (index >= 0) return { index, preview: false, previewFade: 1 }
  const first = lines[0]!
  if (t < first.start - PREVIEW_MS) return null
  return { index: 0, preview: true, previewFade: clamp((t - (first.start - PREVIEW_MS)) / 800) }
}

/** 0…1 share of a word already sung. */
export const wordProgress = (w: TimedWord, t: number): number => clamp((t - w.start) / Math.max(1, w.end - w.start))

/** Index of the word being sung in `line` (the last started one); -1 before its first word. */
export function wordInLine(line: TimedLine, t: number): number {
  let found = -1
  line.words.forEach((w, i) => {
    if (w.start <= t) found = i
  })
  return found
}

/**
 * 0…1 dimming during a long instrumental gap after `line`, waking just before the next line.
 * Mirrors the Ship style, so every style rests the same way.
 */
export function gapDim(line: TimedLine, next: TimedLine | undefined, t: number): number {
  const idle = t - line.end
  const nextIn = next ? next.start - t : Number.POSITIVE_INFINITY
  return clamp((idle - 2500) / 1500) * clamp((nextIn - 400) / 1200)
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!)

/**
 * Splits lines longer than `max` words into balanced groups (11 words with max 5 → 4, 4, 3),
 * each timed by its own words. Instrumental breaks (no words) stay as they are.
 */
export function splitLines(lines: readonly TimedLine[], max: number): TimedLine[] {
  return lines.flatMap((line) => {
    const count = Math.ceil(line.words.length / max)
    if (count <= 1) return [line]
    const size = line.words.length / count
    return Array.from({ length: count }, (_, g) => {
      const words = line.words.slice(Math.ceil(g * size), Math.ceil((g + 1) * size))
      return { text: words.map((w) => w.text).join(' '), start: words[0]!.start, end: words.at(-1)!.end, words }
    })
  })
}

/**
 * Joins sung lines that follow each other closely (at most `gapMs` apart) while they fit in
 * `max` words together, so short lines share one group. Instrumental breaks stay as they are.
 */
export function joinLines(lines: readonly TimedLine[], max: number, gapMs: number): TimedLine[] {
  const out: TimedLine[] = []
  for (const line of lines) {
    const prev = out.at(-1)
    if (prev?.words.length && line.words.length && line.start - prev.end <= gapMs && prev.words.length + line.words.length <= max) {
      const words = [...prev.words, ...line.words]
      out[out.length - 1] = { text: `${prev.text} ${line.text}`, start: prev.start, end: line.end, words }
    } else out.push(line)
  }
  return out
}

/** Slot reels roll through other words of the same song that fit the reel, so every face is a real word. */
export function decoy(word: string, songWords: string[], seed: number): string {
  const fits = songWords.filter((w) => w !== word && [...w].length <= [...word].length + 1)
  const pool = fits.length ? fits : songWords
  return pool[Math.floor(((hashSigned(seed) + 1) / 2) * pool.length) % pool.length] ?? word
}

/** Stable integer seed for a line and word, for deterministic per-word variation. */
export const seedOf = (line: number, word = 0, salt = 0): number => line * 7919 + word * 104_729 + salt * 1_299_709
