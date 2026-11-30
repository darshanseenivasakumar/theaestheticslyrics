/** A rectangle in device-independent pixels. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** "Both Displays": every display as one scene, and which one a window covers. */
export interface SceneLayout {
  /** Every display, relative to the top-left of their union. */
  rects: Rect[]
  /** The display this window covers (an index into `rects`). */
  index: number
  /** The main display (the one chosen before "Both Displays"); styles that do not span stay there. */
  primary: number
}

/**
 * Display bounds as one scene: moved so their union starts at 0,0. Bounds are in DIP, so
 * displays with different scale factors line up.
 */
export function sceneRects(bounds: readonly Rect[]): Rect[] {
  if (!bounds.length) return []
  const left = Math.min(...bounds.map((b) => b.x))
  const top = Math.min(...bounds.map((b) => b.y))
  return bounds.map((b) => ({ x: b.x - left, y: b.y - top, width: b.width, height: b.height }))
}

/**
 * Where the shared scene is drawn: the band every display can show, so nothing falls where
 * a display is missing. Side by side, that is the full width over the height they share;
 * stacked, the full height over the width they share; otherwise their whole union.
 */
export function sceneArea(rects: readonly Rect[]): Rect {
  const left = Math.min(...rects.map((r) => r.x))
  const top = Math.min(...rects.map((r) => r.y))
  const right = Math.max(...rects.map((r) => r.x + r.width))
  const bottom = Math.max(...rects.map((r) => r.y + r.height))
  const sharedTop = Math.max(...rects.map((r) => r.y))
  const sharedBottom = Math.min(...rects.map((r) => r.y + r.height))
  const sharedLeft = Math.max(...rects.map((r) => r.x))
  const sharedRight = Math.min(...rects.map((r) => r.x + r.width))
  if (sharedBottom > sharedTop && right - left > bottom - top) {
    return { x: left, y: sharedTop, width: right - left, height: sharedBottom - sharedTop }
  }
  if (sharedRight > sharedLeft) return { x: sharedLeft, y: top, width: sharedRight - sharedLeft, height: bottom - top }
  return { x: left, y: top, width: right - left, height: bottom - top }
}
