import { describe, expect, it } from 'vitest'
import { decoy, joinLines, splitLines } from '../src/renderer/src/stage/styles/common'
import type { TimedLine } from '../src/shared/types'

describe('splitLines', () => {
  const line = (count: number, start = 0): TimedLine => {
    const words = Array.from({ length: count }, (_, i) => ({ text: `w${i}`, start: start + i * 100, end: start + i * 100 + 90 }))
    return { text: words.map((w) => w.text).join(' '), start, end: words.at(-1)?.end ?? start, words }
  }

  it('keeps short lines and breaks as they are', () => {
    const short = line(5)
    const pause = { text: '', start: 900, end: 900, words: [] }
    expect(splitLines([short, pause], 5)).toEqual([short, pause])
  })

  it('splits a long line into balanced groups timed by their own words', () => {
    const groups = splitLines([line(11, 1000)], 5)
    expect(groups.map((g) => g.words.length)).toEqual([4, 4, 3])
    expect(groups[1]).toMatchObject({ text: 'w4 w5 w6 w7', start: 1400, end: 1790 })
  })
})

describe('slot reel decoys', () => {
  const song = ['Midnight', 'city', 'every', 'window', 'burning', 'fire', 'eyes']

  it('rolls through real words of the song, never the word it lands on', () => {
    for (let seed = 0; seed < 50; seed++) {
      const d = decoy('fire', song, seed)
      expect(song).toContain(d)
      expect(d).not.toBe('fire')
      expect([...d].length).toBeLessThanOrEqual(5)
    }
  })

  it('falls back to any song word when none is short enough', () => {
    expect(song).toContain(decoy('a', song, 3))
  })
})

describe('joinLines', () => {
  const at = (start: number, n: number): TimedLine => {
    const words = Array.from({ length: n }, (_, k) => ({ text: `w${k}`, start: start + k * 100, end: start + k * 100 + 90 }))
    return { text: words.map((w) => w.text).join(' '), start, end: words.at(-1)!.end, words }
  }

  it('joins close lines while they fit, and keeps pauses and breaks apart', () => {
    const brk: TimedLine = { text: '', start: 3000, end: 6000, words: [] }
    const joined = joinLines([at(0, 3), at(400, 4), at(900, 3), brk, at(6000, 2), at(20_000, 2)], 9, 1500)
    expect(joined.map((l) => l.words.length)).toEqual([7, 3, 0, 2, 2])
    expect(joined[0]).toMatchObject({ start: 0, end: 790 })
  })
})
