import type { State } from '../../cells/cells.ts'
import type { Facts } from '../releases.ts'

/** A small world in which all is well, unless a test says something else. What follows from that follows here too, as `standingOf` would see it. */
export function factsOf(state: State, now: Date, more: Partial<Facts> = {}): Facts {
  const { mainReady = true, nextReady: second = true } = more
  return { now, figures: true, engine: true, shared: true, runs: {}, before: [], mainAnswers: mainReady, nextAnswers: second, nextStill: second, ...more, mainReady, nextReady: second && (mainReady || !state.mainHasNext) }
}
