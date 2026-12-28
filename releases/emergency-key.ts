// The emergency key (`by-hand` in platform-clusters) puts an app back inside its cell, also while Pave is off. It tells everybody what it did at /v1/uses.
// The release controller reads that and takes it over. Otherwise the next thing that OpenRiti writes would bring the bad version back.
import type { State, Use } from '../cells/cells.ts'
import type { Ask } from './releases.ts'

export type Told = { app: string; do: string; who: string; at: string; state: string }

/** The uses for each app in production, the oldest first. When nobody answers, there is nothing to take over, and the next look asks again. */
export async function usesOfTheKey(where: string | undefined): Promise<Map<string, Told[]>> {
  if (!where) return new Map()
  try {
    const answer = await fetch(where, { signal: AbortSignal.timeout(3_000) }), { uses } = await answer.json() as { uses: Told[] }
    // An entry that lacks a field is no use of the key, and must not stop the orders of its app.
    return Map.groupBy(uses.filter(use => use && [use.app, use.do, use.who, use.at, use.state].every(field => typeof field === 'string')), use => use.app)
  } catch { return new Map() }
}

/**
 * The orders that follow from them. Each use counts once, only when it really ended, and only when nothing happened to the release since.
 * The last one counts, so while that one is at work nothing is taken over. An older one never counts after a newer one.
 * Whoever went back and then stopped the app did both: when it goes on, the calls must not go to the version that they had left.
 */
export function ordersOf(told: Told[] = [], state: State): { order: Ask; use: Use }[] {
  if (told.at(-1)?.state === 'at work') return []
  const since = Math.max(...[state.since, ...state.uses.map(use => use.at)].map(at => Date.parse(at)))
  const ended = told.filter(({ at, state: end, do: what }) => ((what === 'back' && end.startsWith('back at')) || (what === 'stop' && end.startsWith('stopped')))
    && Date.parse(at) > since), last = ended.at(-1)
  const both = last?.do === 'stop' ? [...ended.filter(use => use.do === 'back').slice(-1), last] : last ? [last] : []
  return both.map(({ do: what, who, at }) => what === 'back' ? { order: { id: state.asked, do: 'gone-back', by: who }, use: { do: 'back', who, at } } : { order: { id: state.asked, do: 'pause', by: who }, use: { do: 'stop', who, at } })
}
