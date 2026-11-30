import type { ParsedLine } from './lrc'
import type { FetchLike } from './lrclib'
import { MIN_SCORE, scoreMatch, type TrackQuery } from './match'
import { cleanTitle, primaryArtist } from './normalize'

export interface NeteaseSong {
  id: number
  title: string
  artist: string
  album: string
  durationSec: number
}

export type NeteaseResult =
  | { status: 'found'; yrc: string; song: NeteaseSong }
  /** No word timing, but line-timed LRC for the same recording (same identity and length). */
  | { status: 'lines'; lrc: string; song: NeteaseSong }
  /** NetEase marks the recording as pure music (`pureMusic`). */
  | { status: 'instrumental'; song: NeteaseSong }
  | { status: 'not-found' }
  | { status: 'error'; message: string }

/** Word timings only fit the exact recording, so its length must agree closely. */
const MAX_GAP_S = 3
const MAX_CANDIDATES = 3
const MIN_TIMED_LINES = 3
const TIMED_LINE = /^\[\d+,\d+\]/gm
const TIMED_LRC_LINE = /^\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*\S/gm
/** Credit lines NetEase times before the lyrics ("作词 : …", "Lyrics by：…"). */
const CREDIT = /[：]|^\s*[\p{L}\s/&]{1,40}?\s*\bby\s*[:：]|^\s*(?:词|曲|作词|作曲|编曲|制作人|混音|母带|和声|吉他|监制|出品|发行)\s*[:：]/iu
const LEADING_LINES_CHECKED = 15
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'

type Reply = { kind: 'ok'; body: Record<string, unknown> } | { kind: 'error'; message: string }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function toSongs(body: Record<string, unknown>): NeteaseSong[] {
  const songs = isRecord(body.result) && Array.isArray(body.result.songs) ? body.result.songs : []
  return songs.flatMap((s: unknown) => {
    if (!isRecord(s) || typeof s.id !== 'number' || typeof s.name !== 'string') return []
    const artists = Array.isArray(s.ar) ? s.ar.map((a: unknown) => (isRecord(a) && typeof a.name === 'string' ? a.name : '')) : []
    return [
      {
        id: s.id,
        title: s.name,
        artist: artists.filter(Boolean).join(', '),
        album: isRecord(s.al) && typeof s.al.name === 'string' ? s.al.name : '',
        durationSec: typeof s.dt === 'number' ? s.dt / 1000 : 0
      }
    ]
  })
}

const readYrc = (body: Record<string, unknown>): string | null =>
  isRecord(body.yrc) && typeof body.yrc.lyric === 'string' ? body.yrc.lyric : null

/** Line-timed LRC, unless NetEase says the song has none (`nolyric`). */
const readLrc = (body: Record<string, unknown>): string | null =>
  body.nolyric !== true && isRecord(body.lrc) && typeof body.lrc.lyric === 'string' ? body.lrc.lyric : null

/** Drops the credit lines NetEase times at the very start; a colon later on is a real lyric. */
export function stripCredits(lines: ParsedLine[]): ParsedLine[] {
  let drop = 0
  for (const line of lines.slice(0, LEADING_LINES_CHECKED)) {
    const text = line.text.trim()
    if (text && !CREDIT.test(text)) break
    drop++
  }
  return lines.slice(drop)
}

/**
 * NetEase Cloud Music (unofficial web API): many songs carry real per-word timing ("YRC").
 * Used alongside LRCLIB; any failure here simply falls back to LRCLIB's line timing.
 */
export class NeteaseClient {
  private readonly fetch: FetchLike
  private readonly timeoutMs: number
  private readonly baseUrl: string

  constructor(opts: { fetch?: FetchLike; timeoutMs?: number; baseUrl?: string } = {}) {
    this.fetch = opts.fetch ?? ((url, init) => globalThis.fetch(url, init))
    this.timeoutMs = opts.timeoutMs ?? 6000
    this.baseUrl = (opts.baseUrl ?? 'https://music.163.com').replace(/\/$/, '')
  }

  async find(q: TrackQuery): Promise<NeteaseResult> {
    const terms = [cleanTitle(q.title), q.artist.trim() ? primaryArtist(q.artist) : q.album.trim()].filter(Boolean).join(' ')
    const search = await this.get(`/api/cloudsearch/pc?${new URLSearchParams({ s: terms, type: '1', offset: '0', limit: '10' })}`)
    if (search.kind === 'error') return { status: 'error', message: search.message }

    const candidates = toSongs(search.body)
      .map((song) => ({ song, score: scoreMatch(q, { title: song.title, artist: song.artist, album: song.album, durationSec: song.durationSec }, MAX_GAP_S) }))
      .filter((c) => c.score >= MIN_SCORE)
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_CANDIDATES)

    let failure: string | null = null
    let answered = false
    // Word timing is worth trying every candidate for; the best line-timed answer is kept meanwhile.
    let fallback: NeteaseResult | null = null
    for (const { song } of candidates) {
      const params = new URLSearchParams({ id: String(song.id), lv: '-1', kv: '-1', tv: '-1', rv: '-1', yv: '-1', ytv: '-1', yrv: '-1' })
      const lyric = await this.get(`/api/song/lyric/v1?${params}`)
      if (lyric.kind === 'error') {
        failure = lyric.message
        continue
      }
      answered = true
      const yrc = readYrc(lyric.body)
      if (yrc && (yrc.match(TIMED_LINE)?.length ?? 0) >= MIN_TIMED_LINES) return { status: 'found', yrc, song }
      if (fallback) continue
      const lrc = readLrc(lyric.body)
      if (lrc && (lrc.match(TIMED_LRC_LINE)?.length ?? 0) >= MIN_TIMED_LINES) fallback = { status: 'lines', lrc, song }
      else if (lyric.body.pureMusic === true) fallback = { status: 'instrumental', song }
    }
    if (fallback) return fallback
    // Only "every request failed" is an error; an answer without timing means not found.
    return failure && !answered ? { status: 'error', message: failure } : { status: 'not-found' }
  }

  private async get(path: string): Promise<Reply> {
    try {
      const res = await this.fetch(`${this.baseUrl}${path}`, {
        headers: { 'User-Agent': BROWSER_UA, Referer: 'https://music.163.com/', Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs)
      })
      if (!res.ok) return { kind: 'error', message: `HTTP ${res.status}` }
      const body = await res.json().catch(() => null)
      if (!isRecord(body)) return { kind: 'error', message: 'unreadable reply' }
      if (body.code !== 200) return { kind: 'error', message: `service code ${String(body.code)}` }
      return { kind: 'ok', body }
    } catch (err) {
      return { kind: 'error', message: err instanceof Error ? err.message : String(err) }
    }
  }
}
