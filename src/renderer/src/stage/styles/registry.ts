import type { StyleId } from '@shared/types'
import { createCode } from './code'
import { createConstellation } from './constellation'
import { createFisheye } from './fisheye'
import { createLines } from './lines'
import { createMessages } from './messages'
import { createShip } from './ship'
import { createSlot } from './slot'
import type { StageStyle } from './types'
import { createVisual } from './visual'

export function createStyle(id: StyleId): StageStyle {
  switch (id) {
    case 'ship':
      return createShip()
    case 'fisheye':
      return createFisheye(false)
    case 'fisheye-visual':
      return createFisheye(true)
    case 'visual':
      return createVisual()
    case 'lines':
      return createLines()
    case 'code':
      return createCode(false)
    case 'code-visual':
      return createCode(true)
    case 'messages':
      return createMessages(false)
    case 'messages-visual':
      return createMessages(true)
    case 'constellation':
      return createConstellation()
    case 'slot':
      return createSlot()
  }
}
