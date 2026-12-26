// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { planSteps } from '@shared/plan'
import { formatStepTime } from '../../../lib/time'
import { arrivals, linkFill, StepRail, StepRow, type StepState } from './StepRail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (states: StepState[], fresh: string[] = [], live = true) => {
  const enter = arrivals(states.map((_, i) => String(i)), (id) => fresh.includes(id))
  act(() =>
    root.render(
      <StepRail>
        {states.map((s, i) => (
          <StepRow key={i} state={s} name={`Step ${i}`} link={linkFill(states, i, live)} enterDelay={enter[i]} nextEnterDelay={enter[i + 1]} />
        ))}
      </StepRail>
    )
  )
}
const rows = () => [...host.querySelectorAll('li')]

describe('StepRail', () => {
  it('steps that were already there stand still; one that arrives slides in with its ring and line', () => {
    draw(['running'])
    expect(host.querySelector('.step-enter, .step-mark-ping, .step-link')).toBeNull()
    const ring = host.querySelector('.step-mark-ring')
    draw(['done', 'running'], ['1'])
    // The same ring changes color: it is never swapped for another one.
    expect(host.querySelector('.step-mark-ring')).toBe(ring)
    expect(rows()[0]!.querySelector('.step-mark')!.getAttribute('data-state')).toBe('done')
    expect(rows()[0]!.querySelectorAll('.step-mark-sign.is-on')).toHaveLength(1)
    expect(rows()[0]!.querySelector('.step-link.is-new')!.getAttribute('data-fill')).toBe('behind')
    expect(rows()[1]!.querySelector('.step-enter')).not.toBeNull()
    expect(rows()[1]!.querySelector('.step-mark-ping')).not.toBeNull()
    // The next frame no longer calls it new: the motion that runs is not cut off.
    draw(['done', 'running'])
    expect(rows()[1]!.querySelector('.step-enter')).not.toBeNull()
  })

  it('only the running step says Working and carries the light; a failed one stays with its cross', () => {
    draw(['done', 'failed', 'running', 'pending'])
    expect(rows().map((r) => r.textContent)).toEqual(['Step 0', 'Step 1Failed', 'Step 2Working', 'Step 3'])
    expect(host.querySelectorAll('.activity-sweep')).toHaveLength(1)
    expect(rows()[1]!.querySelectorAll('.step-mark-sign.is-on')).toHaveLength(2)
    expect(rows().map((r) => r.querySelector('.step-mark')!.getAttribute('aria-label'))).toEqual(['Done', 'Failed', 'Running', 'Not started'])
  })

  it('the line is filled down to the running step, and quiet once the job is over', () => {
    const s: StepState[] = ['done', 'running', 'pending']
    expect(s.map((_, i) => linkFill(s, i, true))).toEqual(['behind', 'ahead', undefined])
    expect(linkFill(['done', 'done'], 0, false)).toBe('over')
  })

  it('steps that arrive together come in one after another', () => {
    expect(arrivals(['a', 'b', 'c'], (id) => id !== 'a')).toEqual([undefined, 0, 50])
  })
})

describe('step texts', () => {
  it('a clock stops on the second it showed; a quick step keeps its tenth', () => {
    expect([formatStepTime(2900, true), formatStepTime(2900), formatStepTime(400), formatStepTime(400, true), formatStepTime(100_000)]).toEqual(['2s', '2s', '0.4s', '0s', '1m 40s'])
  })

  it('a plan section that is one list becomes steps, nested lines stay with theirs; anything else does not', () => {
    expect(planSteps('1. Read **a.ts**\n2. Change it\n   - the title\n     - deep\n\n3. Test')).toEqual(['Read **a.ts**', 'Change it\n- the title\n  - deep', 'Test'])
    expect(planSteps('First:\n1. Read\n2. Write')).toBeNull()
    expect(planSteps('1. Only one')).toBeNull()
  })
})
