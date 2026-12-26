/**
 * Dots with no dot yet: the crew to pick from (OnShift), never an empty roster page. The New dot
 * sheet opens only when he clicks.
 */
import { useState } from 'react'
import { DOT_NAME } from '@shared/edition'
import { Blob } from '../../components/dots/Blob'
import { OnShift } from './OnShift'
import { addMarketBot, openDotsView, openNewDot, useDots } from './store'

export function NoDots() {
  const { preview, real } = useDots()
  const loaded = preview || real !== null

  if (loaded) return <OnShift />
  return (
    <>
      <div className="drag h-[45px] shrink-0" />
      <div className="flex min-h-0 flex-1 items-center justify-center" data-dots-empty>
        <p className="text-[14px] text-fg3" role="status">Loading {DOT_NAME.dots}…</p>
      </div>
    </>
  )
}
