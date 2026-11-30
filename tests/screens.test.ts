import { describe, expect, it } from 'vitest'
import { sceneArea, sceneRects, type Rect } from '../src/shared/screens'

const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height })

describe('scene of several displays', () => {
  it('moves the union to 0,0', () => {
    expect(sceneRects([rect(0, 0, 1920, 1080), rect(-1280, 0, 1280, 800)])).toEqual([rect(1280, 0, 1920, 1080), rect(0, 0, 1280, 800)])
  })

  it('draws side-by-side displays in the height they share (a shorter display on the left)', () => {
    expect(sceneArea([rect(1280, 0, 1920, 1080), rect(0, 0, 1280, 800)])).toEqual(rect(0, 0, 3200, 800))
  })

  it('draws stacked displays in the width they share', () => {
    expect(sceneArea([rect(0, 0, 1920, 1080), rect(150, 1080, 1080, 1920)])).toEqual(rect(150, 0, 1080, 3000))
  })

  it('falls back to the whole union for displays touching only at a corner', () => {
    expect(sceneArea([rect(0, 0, 1000, 500), rect(1000, 500, 1000, 500)])).toEqual(rect(0, 0, 2000, 1000))
  })
})
