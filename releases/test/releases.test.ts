// Plays releases against a clock of its own. Every test has the name of a scenario.
import { deepEqual, equal, match, ok, throws } from 'node:assert/strict'
import { test } from 'node:test'
import { bind, firstState, linesOf, OWNERS, placeOf, shareOf } from '../../cells/cells.ts'
import type { Cell, Release, State } from '../../cells/cells.ts'
import { frozen, refunds, shared } from '../../cells/test/world.ts'
import { ask, elsewhere, fromGit, hasCalls, mayStill, production, worse } from '../releases.ts'
import type { Calls, Count, Facts, Turn } from '../releases.ts'
import { factsOf } from './facts-of.ts'

const release = (version: string, kinds: Record<string, string> = { api: 'answers', sender: 'worker' }): Release => ({
  id: version, version, image: `sha256:${version}`, record: `R-${version}`,
  parts: Object.fromEntries(Object.entries(kinds).map(([name, kind]) => [name, { kind, main: `${name}-${version}`, next: `${name}-next-${version}`, uses: [] }]))
})
/** Whoever needs more than half a second for 95 of 100 answers has 1 in 5 that is late, unless a test says something else. */
const count = (all: number, bad = 0, slow = 0.1, late = slow > 0.5 ? all / 5 : 0): Count => ({ all, bad, slow, late })

/** A small world: it says yes to everything, unless a test changes that. */
class World {
  now = Date.parse('2026-12-25T01:00:00Z'); said: string[] = []; steps: string[] = []
  state = firstState('2026-12-25T01:00:00Z')
  facts: Partial<Facts> = {}
  wish: Release
  constructor(wish: Release) { this.wish = wish }
  get(): Facts {
    return factsOf(this.state, new Date(this.now), { calls: { api: { old: count(1350, 2), fresh: count(250), goal: 0.5 } }, ...this.facts })
  }
  #looks = 0
  take({ state, say }: Turn): void {
    if (++this.#looks > 60_000) throw new Error(`a week went by, and it is still at the step "${this.state.step}"`)
    if (state.step !== this.state.step) this.steps.push(state.step)
    if (say && this.said.at(-1) !== say) this.said.push(say)
    this.state = state
  }
  /** Looks every ten seconds. */
  run(minutes: number, look: (state: State, wish: Release, facts: Facts) => Turn = production): this {
    for (let i = 0; i < minutes * 6; i++) { this.now += 10_000; this.take(look(this.state, this.wish, this.get())) }
    return this
  }
  /** Looks until this step begins. */
  to(step: string): this {
    do this.run(0.1); while (this.state.step !== step)
    return this
  }
}
function latest(version = 'v1.0.0'): World {
  const world = new World(release(version)).run(12)
  equal(world.state.step, 'latest')
  world.steps = []; world.said = []
  return world
}

test('A first release is closed until it was healthy for ten minutes', () => {
  const world = new World(release('v1.0.0'))
  world.facts = { mainReady: false }
  world.run(20)
  equal(world.state.open, false)
  world.facts = {}
  world.run(9)
  equal(world.state.open, false)
  world.run(2)
  deepEqual([world.state.open, world.state.step, world.state.main!.version], [true, 'latest', 'v1.0.0'])
  deepEqual(world.said, ['v1.0.0 starts. Nobody can call it until it was healthy for ten minutes', 'v1.0.0 runs. It stays closed for ten minutes, until 01:30, and then it gets every call', 'v1.0.0 was healthy for ten minutes. It is open now'])
})

test('A good release goes 10, 50, 100 and is Latest after half an hour more', () => {
  const world = latest(), start = world.now
  world.wish = release('v1.1.0')
  const shares: [number, number][] = []
  while (world.state.main!.version !== 'v1.1.0') { world.run(1); const s = world.state.share; if (shares.at(-1)?.[1] !== s) shares.push([Math.round((world.now - start) / 60_000), s]) }
  deepEqual(world.steps, ['starting', 'ten', 'fifty', 'all', 'settling', 'moving', 'latest'])
  deepEqual(shares.map(([, share]) => share), [10, 50, 100, 0])
  ok(world.now - start >= 50 * 60_000 && world.now - start < 56 * 60_000)
  deepEqual([world.state.next, world.state.healthy.map(r => r.version)], [null, ['v1.1.0', 'v1.0.0']])
})

test('Worse than the old one', () => {
  const world = latest()
  world.wish = release('v1.1.0')
  world.run(5)
  equal(world.state.share, 10)
  world.facts = { calls: { api: { old: count(1350, 2), fresh: count(150, 6), goal: 0.5 } } }
  world.run(1)
  deepEqual([world.state.share, world.state.main!.version, world.state.left], [0, 'v1.0.0', 'v1.1.0'])
  world.run(1)
  deepEqual([world.state.step, world.state.next], ['latest', null])
  match(world.said.at(-1)!, /goes back to v1.0.0, because api failed 6 of 150 calls, and the old one 2 of 1350/)
  world.facts = {}
  world.run(60)
  deepEqual([world.state.step, world.state.next], ['latest', null])          // it does not start again by itself
  world.wish = release('v1.0.0'); world.run(1)
  equal(world.state.left, '')                                                   // Git names the version that runs
  world.wish = release('v1.1.1'); world.run(1)
  equal(world.state.next!.version, 'v1.1.1')
})

test('Few calls: the release waits, and after a day an approver has to say', () => {
  const world = latest()
  world.wish = release('v1.1.0')
  world.facts = { calls: { api: { old: count(500), fresh: count(40), goal: 0.5 } } }
  world.run(60)
  equal(world.state.share, 10)
  world.run(24 * 60)
  match(world.said.at(-1)!, /fewer than 200 calls in a day/)
  world.take(ask(world.state, { id: '1', do: 'go-on', by: 'marcus' }, world.get()))
  world.run(1)
  equal(world.state.share, 50)
  equal(world.state.goOn, false)                                                // the yes was for one step
})

test('An order that nobody understands changes nothing', () => {
  const world = latest()
  world.wish = release('v1.1.0'); world.run(3)
  const before = world.state
  world.take(ask(world.state, { id: 'x', do: 'stop' as 'pause', by: 'chloe' }, world.get()))
  deepEqual(world.state, { ...before, asked: 'x' })
  match(world.said.at(-1)!, /nobody understands the order "stop", so nothing changes/)
})

test('The figures stop', () => {
  const world = latest()
  world.wish = release('v1.1.0')
  world.run(15)
  equal(world.state.share, 50)
  world.facts = { figures: false }
  world.run(1)
  deepEqual([world.state.step, world.state.share, world.state.workers], ['silent', 0, 'one'])
  world.facts = {}
  world.run(1)
  deepEqual([world.state.step, world.state.share, world.state.left], ['ten', 10, ''])
})

test('Its programs fall three times, or stay down for five minutes: it goes back', () => {
  for (const down of [[1, 1, 1], [6]]) {
    const world = latest()
    world.wish = release('v1.1.0')
    world.run(3)
    for (const minutes of down) { world.facts = { nextReady: false }; world.run(minutes); world.facts = {}; world.run(1) }
    deepEqual([world.state.share, world.state.left, world.state.next], [0, 'v1.1.0', null])
  }
})

test('A new worker runs alone beside the old ones for ten minutes, then the rest follow', () => {
  const app = (version: string) => release(version, { sender: 'worker' })
  const world = new World(app('v1')).run(12)
  world.wish = app('v2'); world.facts = { calls: {} }
  world.run(2)
  deepEqual([world.state.workers, linesOf(world.state, 'sender').main, linesOf(world.state, 'sender').next], ['one', 'sender-v1', 'sender-next-v2'])
  world.run(11)
  deepEqual([world.state.workers, linesOf(world.state, 'sender').main, linesOf(world.state, 'sender').next], ['new', 'sender-v2', undefined])
})

test('03:12', () => {
  const world = latest()
  world.wish = release('v1.1.0')
  world.run(3)
  world.take(ask(world.state, { id: 'a', do: 'rollback', by: 'chloe' }, world.get()))
  deepEqual([world.state.share, world.state.left], [0, 'v1.1.0'])
  world.run(1); world.wish = release('v1.0.0'); world.run(1); world.wish = release('v1.2.0'); world.run(60)
  equal(world.state.main!.version, 'v1.2.0')
  world.steps = []
  const start = world.now
  world.take(ask(world.state, { id: 'b', do: 'rollback', by: 'chloe' }, world.get()))
  while (world.state.share !== 100) world.run(0.5)
  ok(world.now - start < 5 * 60_000)
  equal(world.state.next!.version, 'v1.0.0')
  world.run(5)
  deepEqual([world.state.main!.version, world.state.left, world.state.refused.at(-1)], ['v1.0.0', 'v1.2.0', 'v1.2.0'])
  equal(world.steps.at(-1), 'latest')
})

test('OpenRiti says nothing for half an hour: the shares stay, and then the release goes on', () => {
  const world = latest()
  world.wish = release('v1.1.0'); world.run(5)
  equal(world.state.step, 'ten')
  world.facts = { engine: false, shared: false, nextReady: false }; world.run(30)
  deepEqual([world.state.step, world.state.share], ['ten', 10])
  match(world.said.at(-1)!, /OpenRiti says nothing/)
  world.facts = { shared: false }; world.run(4)
  world.facts = {}; world.run(9)
  equal(world.state.share, 10)
  world.run(2)
  equal(world.state.share, 50)
})

test('A version that did worse may try again, once Git named the version that runs', () => {
  const world = latest()
  world.wish = release('v1.1.0'); world.run(2)
  world.facts = { calls: { api: { old: count(1350, 2), fresh: count(150, 6), goal: 0.5 } } }; world.run(2)
  deepEqual([world.state.left, world.state.step], ['v1.1.0', 'latest'])
  world.facts = {}; world.run(30)
  equal(world.state.step, 'latest')
  world.wish = release('v1.0.0'); world.run(1)
  deepEqual([world.state.left, world.state.refused], ['', []])
  world.wish = release('v1.1.0'); world.run(1)
  equal(world.state.next!.version, 'v1.1.0')
})

test('Somebody went back in the cell itself: no call moves twice', () => {
  const world = latest()
  world.wish = release('v1.1.0'); world.run(60)
  equal(world.state.main!.version, 'v1.1.0')
  world.steps = []
  world.take(ask(world.state, { id: 'h', do: 'gone-back', by: 'chloe' }, world.get()))
  deepEqual([world.state.share, world.state.next!.version, world.state.left], [100, 'v1.0.0', 'v1.1.0'])
  world.run(4)
  deepEqual([world.steps, world.state.main!.version, world.state.share], [['returned', 'settling', 'moving', 'latest'], 'v1.0.0', 0])
})

test('The version before does not start: every call stays where it is', () => {
  const world = latest()
  world.wish = release('v1.1.0'); world.run(60)
  world.facts = { nextReady: false }
  world.take(ask(world.state, { id: 'b', do: 'rollback', by: 'chloe' }, world.get()))
  world.run(12)
  deepEqual([world.state.step, world.state.main!.version, world.state.share, world.state.next], ['latest', 'v1.1.0', 0, null])
})

test('Between two releases the state says since when something is down', () => {
  const world = latest()
  equal(world.state.ill, '')
  world.facts = { mainReady: false }; world.run(1)
  const since = world.state.ill
  ok(Date.parse(since) > 0)
  world.run(5)
  deepEqual([world.state.step, world.state.ill], ['latest', since])
  world.facts = { mainReady: false, engine: false }; world.run(1)
  equal(world.state.ill, since)
  world.facts = {}; world.run(1)
  equal(world.state.ill, '')
})

test('A component that did not change keeps all its calls', () => {
  const world = latest()
  const next = release('v1.1.0'); next.parts.api = world.state.main!.parts.api
  world.state = { ...world.state, next, share: 50, step: 'fifty' }
  deepEqual([shareOf(world.state, 'api'), linesOf(world.state, 'api').next, linesOf(world.state, 'sender').changes], [0, undefined, true])
})

const brought = (version: string): Release => ({ ...release(version), record: 'none' })

test('A version that the owners brought in while Pave was down gets every call once it is healthy', () => {
  const world = latest()
  world.wish = brought('v1.1.0'); world.facts = { nextReady: false, figures: false }
  world.run(3)
  deepEqual([world.state.step, world.state.share], ['starting', 0])
  world.facts = { figures: false }; world.run(1)
  deepEqual([world.steps, world.state.share], [['starting', 'all'], 100])                                    // also without figures
  world.run(33)
  deepEqual([world.state.step, world.state.main!.version], ['latest', 'v1.1.0'])
  const first = new World(brought('v1.0.0')).run(1)
  deepEqual([first.state.step, first.state.open], ['latest', true])
})

test('The owners do not wait for a release under way, nor for Pave to put Git right', () => {
  const world = latest()
  world.wish = release('v1.1.0'); world.run(15)
  equal(world.state.share, 50)
  world.wish = brought('v1.2.0'); world.run(1)
  match(world.said.join(), /every call goes back to v1.0.0, because the owners brought in v1.2.0/)
  world.run(1)
  deepEqual([world.state.next!.version, world.state.share], ['v1.2.0', 100])
  world.facts = { calls: { api: { old: count(0), fresh: count(150, 60), goal: 0.5 } } }; world.run(2)
  deepEqual([world.state.main!.version, world.state.left], ['v1.0.0', 'v1.2.0'])                               // it does worse, so it goes back like any other
  world.facts = {}; world.wish = brought('v1.3.0'); world.run(2)
  deepEqual([world.state.next!.version, world.state.share], ['v1.3.0', 100])
})

test('What the owners bring in does not wait for the last minute of a release under way', () => {
  for (const step of ['moving', 'back']) {
    const world = until(step === 'back' ? 'ten' : step)
    if (step === 'back') { world.take(ask(world.state, { id: 'x', do: 'rollback', by: 'chloe' }, world.get())); world.facts = { mainReady: false } }      // and the old version is down as well
    world.wish = brought('v1.2.0')
    const asked = world.now
    while (world.state.next?.version !== 'v1.2.0') { world.run(0.1); ok(world.now - asked <= 30_000, `${step}: it waits`) }
    equal(world.state.step, 'starting')
  }
})

test('The old one failed more than what the owners brought in: it stays', () => {
  const world = latest()
  world.wish = brought('v1.1.0'); world.facts = { calls: { api: { old: count(300, 60), fresh: count(0), goal: 0.5 } } }; world.run(0.5)
  equal(world.state.was.api, 20)
  world.facts = { calls: { api: { old: count(0), fresh: count(300, 15), goal: 0.5 } } }; world.run(10)
  deepEqual([world.state.step, world.state.share], ['all', 100])
})

test('Figures are late, so nobody looks at them in the first 45 seconds of a step', () => {
  const world = latest()
  world.wish = release('v1.1.0'); world.run(0.5)
  equal(world.state.step, 'ten')
  world.facts = { calls: { api: { old: count(1350, 2), fresh: count(150, 6), goal: 0.5 } } }; world.run(0.5)
  equal(world.state.share, 10)
  world.run(0.5)
  equal(world.state.share, 0)
})

test('What waits says why', () => {
  const world = latest()
  world.wish = release('v1.1.0'); world.facts = { calls: { api: { old: count(500), fresh: count(87), goal: 0.5 } } }; world.run(12)
  equal(world.said.at(-1), 'v1.1.0 waits for calls: it got 80 of the 200 that a step needs')
})

test('While the line "paused" stands in Git, nothing starts it, and when it goes, it goes on', () => {
  const world = latest(), git = (...lines: string[]) => { world.state = fromGit(world.state, lines, new Date(world.now)) }
  const before = world.state
  git(); equal(world.state, before)
  world.take(ask(world.state, { id: '1', do: 'pause', part: 'sender', by: 'chloe' }, world.get()))              // at once, and the line follows
  git('sender'); git('sender')
  world.take(ask(world.state, { id: '2', do: 'resume', part: 'sender', by: 'leila' }, world.get()))
  match(world.said.at(-1)!, /once its line "paused" has left Git/)
  git('sender')
  deepEqual([world.state.paused, world.state.lines], [['sender'], ['sender']])
  world.wish = release('v1.1.0'); world.run(60)
  deepEqual([world.state.main!.version, world.state.paused], ['v1.1.0', ['sender']])                           // a new version keeps it
  git(); deepEqual([world.state.paused, world.state.ill], [[], new Date(world.now).toISOString()])
  world.take(ask(world.state, { id: '3', do: 'pause', part: 'api', by: 'chloe' }, world.get()))
  git('*'); git(); deepEqual(world.state.paused, ['api'])                                                       // nobody took this one back
  git('*'); world.take(ask(world.state, { id: '4', do: 'retire', by: 'chloe' }, world.get()))
  git(); deepEqual(world.state.paused, ['*'])                                                                    // what was retired never starts
})

test('What is paused in staging proves nothing, so it does not count as healthy', () => {
  const world = new World(release('v1.1.0', { api: 'answers', file: 'job' })), order = (id: string, what: 'pause' | 'resume' | 'run', part?: string) => world.take(ask(world.state, { id, do: what, part, by: 'chloe' }, world.get()))
  order('1', 'pause', 'api')
  world.facts = { runs: { file: 'good' } }; world.run(10, elsewhere)
  equal(world.state.step, 'checking')
  order('2', 'resume', 'api'); world.run(1, elsewhere)
  equal(world.state.step, 'healthy')
  for (const part of [undefined, 'file']) {
    order(`3${part}`, 'pause', part); world.run(40, elsewhere)
    equal(world.state.step, 'checking')
    order(`4${part}`, 'resume', part); world.run(1, elsewhere)
    ok(world.state.step === 'healthy' && world.now - Date.parse(world.state.since) < 60_000)                    // its thirty minutes start again
  }
  const runs = world.state.runs
  order('5', 'pause', 'file'); order('6', 'run', 'file')
  match(world.said.at(-1)!, /file does not start: it is paused/)
  order('7', 'run', 'api')
  match(world.said.at(-1)!, /api does not start/)
  deepEqual(world.state.runs, runs)
})

test('A paused app stays where it is', () => {
  const world = latest()
  world.wish = release('v1.1.0'); world.run(3)
  world.take(ask(world.state, { id: 'p', do: 'pause', by: 'leila' }, world.get()))
  world.run(60)
  deepEqual([world.state.step, world.state.paused], ['ten', ['*']])
  world.take(ask(world.state, { id: 'r', do: 'resume', by: 'leila' }, world.get()))
  world.run(5)
  equal(world.state.step, 'ten')
  world.run(6)
  equal(world.state.step, 'fifty')
})

test('In staging a job runs twice before the version is healthy', () => {
  const world = new World(release('v1', { 'payout-file': 'job' }))
  world.run(1, elsewhere)
  deepEqual([world.state.runs['payout-file'].number, world.state.runs['payout-file'].once], [1, '2 1 25 12 *'])
  world.facts = { runs: { 'payout-file': 'going' } }; world.run(5, elsewhere)
  world.facts = { runs: { 'payout-file': 'good' } }; world.run(0.2, elsewhere)
  equal(world.state.runs['payout-file'].number, 2)
  world.run(0.4, elsewhere)
  deepEqual([world.state.step, world.state.runs['payout-file'].once], ['healthy', ''])
  // Seen in staging: both runs had ended, and for 86 seconds nobody could say what the version still waits for.
  const slow = new World(release('v1', { 'payout-file': 'job' })).run(1, elsewhere), good = { runs: { 'payout-file': 'good' as const } }
  slow.facts = good; slow.run(0.2, elsewhere); slow.facts = { ...good, mainReady: false }; slow.run(1, elsewhere)
  deepEqual([slow.state.step, slow.said.at(-1)], ['checking', 'payout-file ran twice, and both runs ended well. Its own clock comes back now'])
  slow.facts = good; slow.run(0.2, elsewhere); equal(slow.state.step, 'healthy')
  world.wish = release('v2', { 'payout-file': 'job' }); world.facts = {}; world.run(1, elsewhere)
  world.facts = { runs: { 'payout-file': 'bad' } }; world.run(1, elsewhere)
  equal(world.state.step, 'unhealthy')
  world.facts = {}; world.run(30, elsewhere)
  equal(world.state.step, 'unhealthy')
})

test('Healthy time goes on while doors or copies change, and starts again after a real fall', () => {
  const world = new World(release('v1')).run(1, elsewhere), since = world.state.since
  equal(world.state.step, 'healthy')
  world.facts = { mainReady: false }; world.run(0.5, elsewhere)
  world.facts = {}; world.run(20, elsewhere)
  deepEqual([world.state.step, world.state.since], ['healthy', since])
  world.facts = { mainReady: false }; world.run(2, elsewhere)
  equal(world.state.step, 'checking')
  world.facts = {}; world.run(1, elsewhere)
  equal(world.state.step, 'healthy')
  ok(world.state.since > since)
})

test('OpenRiti says nothing about staging for a while: what was healthy still is', () => {
  const world = new World(release('v1')).run(1, elsewhere), since = world.state.since
  world.facts = { mainReady: false, engine: false }; world.run(20, elsewhere)
  deepEqual([world.state.step, world.state.since], ['healthy', since])
  world.facts = { mainReady: false }; world.run(2, elsewhere)                  // it answers again, and the program is down
  equal(world.state.step, 'checking')
})

test('One failed call is not worse, and slow is worse only beside the old one and the promise', () => {
  const calls = (old: Count, fresh: Count): Calls => ({ api: { old, fresh, goal: 0.5 } }), before = { was: {}, wasSlow: {} }
  equal(worse(calls(count(1350), count(20, 1)), before), null)
  equal(worse(calls(count(1000, 50), count(200, 11)), before), null)
  equal(worse(calls(count(1000, 0, 0.6), count(200, 0, 0.7)), before), null)
  match(worse(calls(count(1000, 0, 0.2), count(200, 0, 0.7)), before)!, /0.70 seconds/)
  // Slow needs at least 10 late answers, and more than 1 in 10 of all.
  const late = (fresh: Count, old = count(540, 0, 0.02, 11)) => worse(calls(old, fresh), before) !== null
  deepEqual([late(count(52, 0, 1.2, 9)), late(count(52, 0, 1.2, 10)), late(count(10, 0, 2.4, 10)), late(count(100, 0, 1.7, 10)), late(count(99, 0, 1.7, 10))], [false, true, true, false, true])
  equal(late(count(200, 0, 2.4, 200), count(1800, 0, 2, 1800)), false, 'the old one is as late')
  equal(late(count(200, 0, 2.4, 200), count(1800, 0, 0.6, 1800)), true, 'it is late as well, and four times as quick')
  equal(worse({ api: { old: count(9000, 0, 0.02), fresh: count(1000, 0, 0.02, 40), goal: 0.5, lately: { old: count(900, 0, 0.02), fresh: count(100, 0, 2.2, 40) } } }, before)?.slice(0, 14), 'api needs 2.20', 'the last five minutes count by themselves')
  match(worse(calls(count(0), count(300, 30)), { ...before, was: { api: 0.1 } })!, /failed 30 of 300 calls, and the old one 0.1 of 100 before/)
})

test('9 failed calls of 1,000 are worse than none of 9,000: an app that promises 99.9% may fail one', () => {
  match(worse({ api: { old: count(9000), fresh: count(1000, 9), goal: 0.5 } }, { was: {}, wasSlow: {} })!, /failed 9 of 1000 calls, and the old one 0 of 9000/)
  const world = latest()
  world.wish = release('v1.1.0'); world.facts = { calls: { api: { old: count(9000), fresh: count(1000, 9), goal: 0.5 } } }; world.run(3)
  deepEqual([world.state.main!.version, world.state.left], ['v1.0.0', 'v1.1.0'])
})

test('It begins to fail in minute 24 of the half hour with every call: it goes back within five minutes', () => {
  const world = until('all'), began = Date.parse(world.state.since) + 24 * 60_000
  /** What stands in the figures about so many minutes: 500 calls a minute, and since minute 24 every 25th fails. */
  const counted = (minutes: number) => ({ old: count(0), fresh: count(500 * minutes, 20 * Math.max(0, Math.min(minutes, (world.now - began) / 60_000))) })
  while (world.state.step === 'all') {
    const age = (world.now - Date.parse(world.state.since)) / 60_000
    world.facts = { calls: { api: { ...counted(age), goal: 0.5, ...(age > 5 ? { lately: counted(5) } : {}) } } }
    world.run(0.1)
  }
  deepEqual([world.state.step, world.state.main!.version], ['back', 'v1.0.0'])
  ok(world.now - began < 5 * 60_000)
})

/** The new version gets so many calls a minute, and each `every`th answer takes two seconds. The old one gets nine times as many, and 2 of 100 are late. */
function bankIsLate(world: World, calls: number, every: number, first = every): void {
  const look = (minutes: number) => {
    const all = Math.floor(calls * minutes), late = Math.floor((all - first) / every) + 1, part = late / all, old = 9 * all
    return { old: count(old, 0, 0.02, old / 50), fresh: count(all, 0, part > 0.05 ? 1 + 1.5 * (1 - 0.05 / part) : 0.02, late) }
  }
  world.facts = { calls: { api: { ...look((world.now + 10_000 - Date.parse(world.state.since)) / 60_000), goal: 0.5 } } }
}

test('The bank answers late for 2 of 100 payments of both versions, and early in the step for 3 of 52: the new version is as good, and stays', () => {
  const world = until('ten')
  world.facts = { calls: { api: { old: count(470, 0, 0.02, 9), fresh: count(52, 0, 1.2, 3), goal: 0.5 } } }; world.run(3)
  equal(world.state.step, 'ten')
  while (world.state.step === 'ten') { bankIsLate(world, 21, 50, 3); world.run(0.1) }
  deepEqual([world.state.step, world.state.left], ['fifty', ''])
})

test('A version that is really slower goes back within its first step, with 14 calls a minute: when every answer is late after a minute, half of them after two, and 1 in 5 after four', () => {
  for (const [every, minutes] of [[1, 1], [2, 2], [5, 4]] as const) {
    const world = until('ten'), began = world.now
    while (world.state.step === 'ten') { bankIsLate(world, 14, every); world.run(0.1) }
    deepEqual([world.state.step, world.state.left], ['back', 'v1.1.0'])
    ok(world.now - began <= minutes * 60_000, `1 in ${every}: ${(world.now - began) / 1000} s`)
  }
})

test('Slower than the goal and faster than the old one: it stays, also when the old one has no call any more', () => {
  const world = latest(), old = { old: count(1350, 40, 0.6), goal: 0.5 }
  world.wish = release('v1.0.1'); world.facts = { calls: { api: { ...old, fresh: count(250, 0, 0.55) } } }
  while (world.state.step !== 'all') world.run(0.1)
  world.facts = { calls: { api: { old: count(0, 0, 0), fresh: count(250, 0, 0.55), goal: 0.5 } } }; world.run(2)
  deepEqual([world.state.step, world.state.wasSlow], ['all', { api: 0.6 }])
  world.facts = { calls: { api: { old: count(0, 0, 0), fresh: count(250, 0, 0.95), goal: 0.5 } } }; world.run(1)
  match(world.said.join(), /needs 0.95 seconds for an answer, promised 0.5, and the old one needed 0.60/)
})

/** A release of v1.1.0 as far as this step. */
function until(step: string): World {
  const world = latest()
  world.wish = release('v1.1.0')
  while (world.state.step !== step) world.run(0.1)
  return world
}

test('One person goes back while the first line takes the new version over', () => {
  for (const step of ['settling', 'moving']) {
    const world = until(step)
    world.facts = { mainReady: false, shared: false }; world.run(1)
    equal(world.state.step, step)
    world.take(ask(world.state, { id: 'x', do: 'rollback', by: 'chloe' }, world.get()))
    deepEqual([world.state.step, world.state.share, linesOf(world.state, 'api').main, linesOf(world.state, 'sender').main, world.state.asked], ['back', 0, 'api-v1.0.0', 'sender-v1.0.0', 'x'])
    world.facts = {}; world.run(2)
    deepEqual([world.state.step, world.state.main!.version, world.state.next, world.state.left, world.state.refused], ['latest', 'v1.0.0', null, 'v1.1.0', ['v1.1.0']])
  }
})

test('A release leaves nothing behind: the second line loses its calls first, and its programs end a minute later', () => {
  for (const end of ['moving', 'back']) {
    const world = until(end === 'back' ? 'ten' : end)
    if (end === 'back') world.take(ask(world.state, { id: 'x', do: 'rollback', by: 'chloe' }, world.get()))
    world.facts = { shared: false }; world.run(3)                                 // the doors follow late, and the minute begins with them
    deepEqual([world.state.step, world.state.share, !!world.state.next], [end, 0, true])
    world.facts = {}
    const followed = world.now
    while (world.state.next) world.run(0.1)
    const seconds = (world.now - followed) / 1000
    ok(seconds >= 60 && seconds <= 80, `${end}: ${seconds} seconds`)
    equal(world.state.step, 'latest')
  }
})

/** Somebody goes back now, and this is what the cluster says from then on. */
const goesBack = <W extends World>(world: W, facts: Partial<Facts> = {}): W => { world.take(ask(world.state, { id: 'x', do: 'rollback', by: 'chloe' }, world.get())); world.facts = facts; return world }
const good = 'sha256:v1.0.0'

test('The old version falls after its calls are back: this release ends all the same, and a mended version can start', () => {
  const world = goesBack(until('fifty')); world.run(0.5)
  world.facts = { mainReady: false }; world.run(2)                                // a worker meets a message that it does not know
  deepEqual([world.state.step, world.state.next, world.state.main!.version, world.state.ill !== ''], ['latest', null, 'v1.0.0', true])
  world.wish = release('v1.0.0'); world.run(0.5)                                   // Git names it again
  world.wish = release('v1.2.0'); world.facts = {}; world.run(1)
  deepEqual([world.state.step, world.state.next!.version], ['ten', 'v1.2.0'])
})

test('The first line never had the new version, and a program of the old one is down: the calls are back as soon as the doors follow, and nobody waits for that program', () => {
  for (const step of ['starting', 'ten', 'fifty', 'all']) {
    const world = goesBack(until(step), { mainReady: false, shared: false })
    world.run(0.2)
    equal(hasCalls(world.state, good), 'not yet', step)
    world.facts = { mainReady: false }; world.run(0.1)
    equal(hasCalls(world.state, good), 'yes', step)
    world.run(1.5)
    deepEqual([world.state.step, world.said.at(-1)], ['latest', 'every call goes back to v1.0.0, because a person asked for it (v1.1.0)'], step)
  }
})

test('The first line had the new version too, and the old one does not come up there: nobody says that all is well, and after ten minutes a mended version can start', () => {
  for (const step of ['settling', 'moving']) for (const [engine, begins] of [[true, 'v1.0.0 does not come up again'], [false, 'OpenRiti says nothing about v1.0.0']] as const) {
    const world = goesBack(until(step), { mainReady: false, engine }), about = `${step}, ${begins}`
    world.run(9)
    deepEqual([world.state.step, world.state.falls, hasCalls(world.state, good), world.said.at(-1)], ['back', 0, 'not yet', `${begins}, so v1.1.0 may still answer`], about)
    world.run(1.2)
    deepEqual([world.state.step, world.state.falls, hasCalls(world.state, good), world.said.at(-1)], ['back', 1, 'late', `${begins}, so v1.1.0 may still answer. A mended version can start now`], about)
    world.run(1.2)
    deepEqual([world.state.step, world.state.next, world.now - Date.parse(world.state.ill) > 60_000, hasCalls(world.state, good)], ['latest', null, true, 'late'], `${about}: it is ill since then, and not since a second ago`)
    world.wish = release('v1.0.0'); world.run(0.2)                                 // Git names it again
    world.wish = release('v1.2.0'); world.run(1)
    equal(world.state.next!.version, 'v1.2.0', about)
    // v1.2.0 does worse, and the first line still has the program of v1.1.0 in it. So that one is named, and not the one that never was there.
    goesBack(world, { mainReady: false, engine }); world.run(6)
    equal(world.said.at(-1), `${begins}, so v1.1.0 may still answer`, about)
    world.facts = {}; world.run(0.1)
    deepEqual([hasCalls(world.state, good), world.said.at(-1), world.state.mainMayHave], ['yes', 'every call is with v1.0.0 again', ''], about)
  }
})

test('The first line had the new version too, and only a worker of the old one does not come up there: every call is with the old one, and nobody says that the other one may still answer', () => {
  for (const step of ['settling', 'moving']) {
    const world = goesBack(until(step), { mainReady: false, mainAnswers: true })
    world.run(0.2); deepEqual([hasCalls(world.state, good), mayStill(world.state)], ['yes', undefined], step)
    world.run(1.5); deepEqual([world.state.step, world.said.at(-1)], ['latest', 'every call goes back to v1.0.0, because a person asked for it (v1.1.0)'], step)
  }
})

test('Somebody goes back after a release, and the good version falls while the first line still changes to it: after ten minutes a mended version can start', () => {
  const world = goesBack(until('settling').to('latest'), { mainReady: false }).to('settling')
  world.run(5); world.facts = { mainReady: false, nextReady: false }; world.run(9)
  deepEqual([world.state.step, world.state.falls], ['settling', 1])
  world.run(1.2)
  deepEqual([world.state.step, world.state.share, world.said.at(-1)], ['moving', 0, 'v1.0.0 does not stay up, so v1.1.0 may still answer'], 'its last calls leave the second line first')
  world.run(1.2)
  const may = 'v1.0.0 is not up again yet, so v1.1.0 may still answer'
  deepEqual([world.state.step, world.state.main!.version, world.state.next, world.said.at(-1), mayStill(world.state)], ['latest', 'v1.0.0', null, `${may}. A mended version can start now`, may])
  world.wish = release('v1.2.0'); world.run(1)
  equal(world.state.next!.version, 'v1.2.0')
  world.facts = {}; world.run(0.1)
  equal(mayStill(world.state), undefined)

  // What two owners bring in meanwhile waits for one minute and not for ten, because a program that starts anew is back within one.
  const down = { mainReady: false, nextReady: false }, soon = goesBack(until('settling').to('latest'), { mainReady: false }).to('settling')
  soon.wish = { ...release('v1.2.0'), record: 'none' }; soon.facts = down; soon.run(0.8)
  deepEqual([soon.state.step, soon.state.share], ['settling', 100])
  soon.run(1)
  deepEqual([soon.state.step, soon.state.next!.version], ['starting', 'v1.2.0'])
})

test('Somebody went back after a release, and the first line does not change: every call stays with the good version as long as one copy of it answers, whoever brings in what meanwhile', () => {
  const hangs = (): World => { const world = goesBack(until('settling').to('latest'), { mainReady: false }).to('settling'); return world.run(20) }
  const stays = (world: World, about: string) => deepEqual([world.state.step, world.state.next!.version, world.state.share, mayStill(world.state)], ['settling', 'v1.0.0', 100, undefined], about)
  const down = { mainReady: false, nextReady: false }, few = { ...down, nextStill: true }
  for (const record of ['R-9', 'none']) {
    const whose = record === 'none' ? 'the owners bring in v1.2.0 by hand' : 'v1.2.0 comes from our pipeline'
    const short = hangs(); short.wish = { ...release('v1.2.0'), record }; short.facts = few; short.run(180)
    stays(short, `one of three copies finds no room for three hours, and ${whose}`)
    const moves = hangs(); moves.wish = { ...release('v1.2.0'), record }
    for (let i = 0; i < 6; i++) { moves.facts = few; moves.run(0.5); stays(moves, `copy ${i} moves to another computer, and ${whose}`); moves.facts = { mainReady: false }; moves.run(1) }
    // It answers nobody for half a minute, once a day. Such falls are not added up.
    const days = hangs(); days.wish = { ...release('v1.2.0'), record }
    for (let day = 0; day < 5; day++) { days.facts = down; days.run(0.5); stays(days, `day ${day}, and ${whose}`); days.facts = { mainReady: false }; days.run(24 * 60) }
    stays(days, whose)
  }
  // It falls again and again within minutes: nobody can rely on it, and a mended version has to be able to start.
  const often = hangs()
  for (let i = 0; i < 3; i++) { often.facts = down; often.run(0.5); often.facts = { mainReady: false }; often.run(2) }
  deepEqual([often.state.step, often.state.main!.version, mayStill(often.state)], ['latest', 'v1.0.0', 'v1.0.0 is not up again yet, so v1.1.0 may still answer'])
})

test('Nobody answers in the second line any more while the first one still changes: the state says so at once, and no longer than it is true', () => {
  for (const world of [until('settling'), goesBack(until('settling').to('latest'), { mainReady: false }).to('settling')]) {
    const says = (facts: Partial<Facts>): boolean => { world.facts = { mainReady: false, ...facts }; world.run(0.2); equal(world.state.step, 'settling'); return world.state.unanswered }
    equal(says({}), false, 'the first line is not up yet, and nobody calls it')
    equal(says({ nextReady: false, nextStill: true }), false, 'two of three copies answer')
    equal(says({ nextReady: false, engine: false }), false, 'OpenRiti is silent, so nobody knows')
    equal(says({ nextReady: false }), true)
    equal(says({ nextReady: false, engine: false }), true, 'it is silent again, and what was seen last still stands')
    equal(says({}), false, 'they answer again, and the first line still changes')
    says({ nextReady: false }); says({ engine: false })
    equal(says({}), false, 'they answered again while OpenRiti said nothing about another part, and now it does')
    says({ nextReady: false }); world.facts = {}; world.run(3)
    deepEqual([world.state.step, world.state.unanswered], ['latest', false])
  }
  const falls = until('settling'); falls.facts = { mainReady: false, nextReady: false }; falls.run(11)
  deepEqual([falls.state.main!.version, falls.state.unanswered], ['v1.0.0', false], 'every call went back, so nobody asks the second line')
})

test('The first line comes up and falls again, three times, while the second one answers every call: every call goes back', () => {
  const world = until('settling')
  for (let i = 0; i < 3; i++) { world.facts = { mainReady: false }; world.run(4); equal(world.state.step, 'settling', `fall ${i}`); world.facts = {}; world.run(0.1) }
  world.facts = { mainReady: false }; world.run(0.2)
  deepEqual([world.state.step, world.said.at(-1)], ['back', 'every call goes back to v1.0.0, because its programs do not stay up (v1.1.0)'])
})

test('What two owners bring in never waits for a worker of the good version', () => {
  const ended = (): World => until('settling').to('latest'), owners = { ...release('v1.2.0'), record: 'none' }, soon = (world: World): void => { world.wish = owners; world.run(1) }
  const starts = goesBack(ended(), { nextReady: false, nextAnswers: true })
  starts.run(1); equal(starts.state.step, 'returning')
  soon(starts); ok(!['returning', 'latest'].includes(starts.state.step), starts.state.step)
  const comes = goesBack(ended(), { nextReady: false }); comes.run(1); soon(comes)
  equal(comes.state.step, 'returning', 'what answers calls is not up yet, so nobody may call it')
  const settles = goesBack(ended(), { mainReady: false, mainAnswers: true }).to('settling')
  settles.run(1); equal(settles.state.step, 'settling')
  soon(settles)
  deepEqual([settles.state.main!.version, settles.state.next!.version], ['v1.0.0', 'v1.2.0'], 'it runs beside the good version already')
})

test('The good version comes up in the very last minute of the way back: the last words say that every call is with it', () => {
  const world = goesBack(until('settling'), { mainReady: false }); world.run(10.5)
  deepEqual([world.state.step, world.state.ill, world.said.at(-1)], ['back', '', 'v1.0.0 does not come up again, so v1.1.0 may still answer. A mended version can start now'])
  world.facts = {}; world.run(0.1)
  deepEqual([world.state.step, world.state.falls, mayStill(world.state), world.said.at(-1)], ['back', 0, undefined, 'every call is with v1.0.0 again'])
  world.run(60)
  deepEqual([world.state.step, world.state.ill, world.said.at(-1)], ['latest', '', 'every call is with v1.0.0 again'])
  // Its worker is still down, and the page goes on saying so.
  const worker = goesBack(until('settling'), { mainReady: false }); worker.run(10.5); worker.facts = { mainReady: false, mainAnswers: true }; worker.run(0.1)
  deepEqual([worker.state.step, worker.state.falls, worker.said.at(-1)], ['back', 1, 'every call is with v1.0.0 again'])
  // It is up in time: then the last words tell why every call went back, and they stay.
  const well = goesBack(until('settling'), { mainReady: false }); well.run(3); well.facts = {}; well.run(60)
  deepEqual([well.state.step, well.said.at(-1)], ['latest', 'every call goes back to v1.0.0, because a person asked for it (v1.1.0)'])
})

test('v1.1.0 went back, and v1.0.0 did not come up again: once the mended v1.2.0 has every call nobody asks the first line, and when v1.2.0 goes back too, both may still answer', () => {
  /** v1.0.0 is Latest, and in the first line v1.1.0 may still answer. */
  const doubt = (): World => { const world = goesBack(until('settling'), { mainReady: false }).to('latest'); world.wish = release('v1.2.0'); return world }
  const says = (who: string) => `v1.0.0 is not up again yet, so ${who} may still answer`
  for (const [step, wanted] of [['starting', says('v1.1.0')], ['ten', says('v1.1.0')], ['fifty', says('v1.1.0')], ['all', undefined], ['settling', undefined]] as const) equal(mayStill(doubt().to(step).state), wanted, step)
  const never = goesBack(doubt().to('all'), { mainReady: false })
  deepEqual([never.state.step, mayStill(never.state)], ['back', says('v1.1.0')], 'the first line was never told to run v1.2.0')
  const twice = goesBack(doubt().to('settling'), { mainReady: false })
  deepEqual([twice.state.step, mayStill(twice.state)], ['back', says('v1.1.0 or v1.2.0')])
  twice.wish = release('v1.3.0'); goesBack(twice.to('settling'), { mainReady: false })
  equal(mayStill(twice.state), says('v1.1.0 or v1.2.0 or v1.3.0'))
  // No figures arrive in that step: the calls go back in the same way.
  const blind = doubt().to('settling'); blind.facts = { mainReady: false, figures: false }; blind.run(0.2)
  deepEqual([blind.state.step, mayStill(blind.state)], ['silent', says('v1.1.0 or v1.2.0')])

  // The good version does come up again. The last words had said that another one may answer, so there are new ones.
  const well = doubt(); well.wish = release('v1.0.0'); well.run(30)
  equal(well.said.at(-1), 'v1.0.0 does not come up again, so v1.1.0 may still answer. A mended version can start now')
  well.facts = {}; well.run(0.1)
  deepEqual([well.state.step, well.said.at(-1), mayStill(well.state)], ['latest', 'every call is with v1.0.0 again', undefined])
})

test('The platform changed something about v1.0.0, and that goes back: the words tell the two apart, though both have the same number', () => {
  const world = latest(); world.wish = { ...release('v1.0.0'), id: 'v1.0.0 anew', parts: release('v1.0.0 anew').parts }
  goesBack(world.to('settling'), { mainReady: false })
  equal(mayStill(world.state), 'v1.0.0 is not up again yet, so v1.0.0 as the platform changed it may still answer')
})

test('Somebody goes back after a release, and a worker of the good version does not start: after five minutes every call goes back all the same, because all that answers is up', () => {
  const world = goesBack(until('settling').to('latest'), { nextReady: false, nextAnswers: true })
  world.run(4.8); deepEqual([world.state.step, world.state.share], ['returning', 0])
  world.run(0.4); deepEqual([world.state.step, world.state.share], ['returned', 100])
  // What answers does not start either: nobody sends it a call.
  const none = goesBack(until('settling').to('latest'), { nextReady: false }); none.run(9)
  deepEqual([none.state.step, none.state.share], ['returning', 0])
})

test('Somebody goes back after a release, and the doors follow late: what people left still runs for a whole minute after its last call', () => {
  const world = goesBack(until('settling').to('latest')).to('returned')
  world.facts = { shared: false }; world.run(3)
  world.facts = {}; const followed = world.now
  world.to('settling')
  ok(world.now - followed >= 60_000 && world.now - followed <= 80_000, `${(world.now - followed) / 1000} s`)
})

test('The figures are back, and meanwhile the new version has fallen: it starts again, and when it does not come up the release ends, so a mended one can start', () => {
  const silent = (): World => { const world = until('ten'); world.facts = { figures: false }; return world.to('silent') }
  const down = silent(); down.facts = { nextReady: false }; down.run(0.1)
  deepEqual([down.state.step, down.state.share, down.said.at(-1)], ['starting', 0, 'the figures are back, and v1.1.0 is not up, so it starts again'])
  down.run(11)
  match(down.said.at(-1)!, /^every call goes back to v1\.0\.0, because its programs do not stay up/)
  down.facts = {}; down.wish = release('v1.2.0'); down.run(3)
  equal(down.state.next!.version, 'v1.2.0')
  // It comes up in time, and starts with 10 of 100 calls, as if it had never stopped.
  const late = silent(); late.facts = { nextReady: false }; late.run(5); late.facts = {}; late.run(0.3)
  deepEqual([late.state.step, late.state.share], ['ten', 10])
})

test('Somebody goes back after a release, and only the first line does not change: every call stays where it is well, and after ten minutes the words say what that holds up', () => {
  const world = goesBack(until('settling').to('latest'), { mainReady: false }).to('settling')
  world.wish = release('v1.2.0'); world.run(9)
  deepEqual([world.state.step, world.said.at(-1)], ['settling', 'v1.0.0 has every call, and the old copies change to it too'])
  world.run(60)
  deepEqual([world.state.step, world.state.falls, world.said.at(-1)], ['settling', 0, 'v1.0.0 has every call, and the old copies do not change to it. No other version can start until they do'])
  world.facts = {}; world.run(3)
  deepEqual([world.state.main!.version, world.state.next!.version], ['v1.0.0', 'v1.2.0'])
})

test('Somebody goes back after a release, and a worker of the good version falls over a message that the other one wrote: after ten minutes the calls are where they belong, and a mended version can start', () => {
  const world = goesBack(until('settling').to('latest'), { mainReady: false, mainAnswers: true }).to('settling')
  world.run(9); equal(world.state.step, 'settling')
  world.run(1.2); equal(world.state.step, 'moving')
  world.run(1.2)
  deepEqual([world.state.step, world.state.main!.version, world.state.next, mayStill(world.state), world.said.at(-1)], ['latest', 'v1.0.0', null, undefined, 'every call is with v1.0.0 again, and its programs do not stay up'])
  world.wish = release('v1.2.0'); world.run(1)
  equal(world.state.next!.version, 'v1.2.0')
})

test('Somebody goes back after a release, and the version before does not start: later, one step back leads to the version that ran, and not to the one that did not start', () => {
  const world = goesBack(until('settling').to('latest'), { nextReady: false }).to('latest')
  deepEqual([world.state.main!.version, world.state.healthy.map(one => one.version)], ['v1.1.0', ['v1.1.0', 'v1.0.0']])
  world.facts = {}; world.run(1); world.wish = release('v1.2.0'); world.run(1); world.to('latest')
  goesBack(world)
  deepEqual([world.state.step, world.state.next!.version], ['returning', 'v1.1.0'])
})

test('While every call goes back, Git names a mended version, then the good one, then v1.1.0 anew: that one may start, because Git had named what runs', () => {
  const world = goesBack(until('ten')), names = (version: string) => { world.wish = release(version); world.run(0.1) }
  names('v1.2.0'); names('v1.0.0'); names('v1.1.0')
  equal(world.state.step, 'back')
  world.run(3)
  deepEqual([world.state.next?.version, world.steps.filter(step => step === 'starting').length], ['v1.1.0', 2])
})

test('Who or what took a version back, why, and since when: the state keeps it when the words have gone on', () => {
  const facts = ({ state: { went } }: World) => went && [went.from, went.to, went.by, went.why]
  const worse = until('ten'), before = worse.now; worse.facts = { calls: { api: { old: count(1350, 2), fresh: count(150, 6), goal: 0.5 } } }; worse.run(2)
  deepEqual(facts(worse), ['v1.1.0', 'v1.0.0', '', 'api failed 6 of 150 calls, and the old one 2 of 1350'])
  const { at } = worse.state.went!
  worse.facts = {}; worse.wish = release('v1.0.0'); worse.run(5); worse.wish = release('v1.2.0'); worse.run(1)
  deepEqual([worse.state.next!.version, worse.state.went!.at, Date.parse(at) - before < 120_000], ['v1.2.0', at, true], 'v1.2.0 starts, and it is still there')
  deepEqual(facts(goesBack(until('ten'))), ['v1.1.0', 'v1.0.0', 'chloe', 'a person asked for it'])
  deepEqual(facts(goesBack(until('settling').to('latest'))), ['v1.1.0', 'v1.0.0', 'chloe', 'a person asked for it'])
  const owners = until('ten'); owners.wish = { ...release('v1.2.0'), record: 'none' }; owners.run(0.1)
  deepEqual(facts(owners), ['v1.1.0', 'v1.0.0', OWNERS, 'the owners brought in v1.2.0'])
  // The good version did not start, so nobody left v1.1.0.
  equal(facts(goesBack(until('settling').to('latest'), { nextReady: false }).to('latest')), null)
})

test('The mended version comes in before the way back has ended, or even before Git names the good one again: it starts all the same, and what people left does not', () => {
  for (const [from, at] of [['ten', 'back'], ['latest', 'returning'], ['latest', 'returned'], ['latest', 'settling'], ['latest', 'moving'], ['latest', 'latest']] as const) for (const good of [[release('v1.0.0')], []]) {
    const world = goesBack(from === 'ten' ? until('ten') : until('settling').to('latest')), about = `${at}, Git ${good.length ? 'names' : 'never names'} the good one in between`
    if (world.state.step !== at) world.to(at)
    // Git still names it. The platform changes something about it meanwhile, so it has new content that nobody has refused.
    world.wish = { ...release('v1.1.0'), id: 'v1.1.0 anew', record: 'none' }; world.run(0.1)
    equal(world.state.left, 'v1.1.0', about)
    for (const wish of [...good, release('v1.2.0')]) { world.wish = wish; world.run(0.1); equal(world.state.left, '', about) }
    world.run(5)
    deepEqual([world.state.next?.version, world.state.main!.version, world.steps.filter(step => step === 'starting').length], ['v1.2.0', 'v1.0.0', 2], about)
  }
})

test('What people left never starts again, whatever the platform changes about it, until Git named the good version', () => {
  for (const record of ['R-v1.1.0', 'none']) {
    const world = goesBack(until('ten')); world.wish = { ...release('v1.1.0'), id: 'v1.1.0 anew', record }; world.run(30)
    deepEqual([world.state.step, world.state.next, world.state.left], ['latest', null, 'v1.1.0'], record)
  }
})

test('While somebody goes back after a release, a version that Git names too early does not end it', () => {
  const world = goesBack(until('settling').to('latest'), { nextReady: false }); world.wish = release('v1.0.0'); world.run(1)
  deepEqual([world.state.step, hasCalls(world.state, good)], ['returning', 'not yet'], 'the good version is not up yet')
  world.facts = {}; world.run(5)
  deepEqual([world.state.step, world.state.main!.version, world.state.left, hasCalls(world.state, good)], ['latest', 'v1.0.0', '', 'yes'])
})

test('Going back after a release: the calls are back when the doors have followed, and until then the words say so', () => {
  const world = goesBack(until('settling').to('latest')).to('returned')
  world.facts = { shared: false }; world.run(4)
  deepEqual([world.state.step, hasCalls(world.state, good), world.said.at(-1)], ['returned', 'not yet', 'every call goes to v1.0.0'])
  world.run(2)
  deepEqual([hasCalls(world.state, good), world.said.at(-1)], ['not yet', 'every call should be with v1.0.0, and the doors do not follow'])
  world.facts = {}; world.run(0.1)
  equal(hasCalls(world.state, good), 'yes')
  while (world.state.step !== 'latest') { world.run(0.1); equal(hasCalls(world.state, good), 'yes', world.state.step) }
})

test('The whole app is stopped while its calls go back: nobody gets one, so nobody waits for the doors, and later the good version has every call', () => {
  for (const step of ['ten', 'moving']) {
    const world = goesBack(until(step), { mainReady: false, shared: false })
    world.take(ask(world.state, { id: 'y', do: 'pause', by: 'chloe' }, world.get()))
    equal(hasCalls(world.state, good), 'yes', step)
    world.take(ask(world.state, { id: 'z', do: 'resume', by: 'chloe' }, world.get()))
    equal(hasCalls(world.state, good), 'not yet', step)
    world.facts = {}; world.run(2)
    deepEqual([world.state.step, world.state.main!.version, hasCalls(world.state, good)], ['latest', 'v1.0.0', 'yes'], step)
  }
  equal(hasCalls(until('ten').state, 'sha256:v1.1.0'), 'not yet', 'another version than the one that people have')
})

test('The minute of the second line is cut short only for a version that really starts then', () => {
  const brought = (version: string): Release => ({ ...release(version), record: 'none' })
  const seconds = (world: World): number => { const began = world.now; while (world.state.next && world.state.step === 'back') world.run(0.1); return (world.now - began) / 1000 }
  // The owners had brought in the ill version themselves, and Git still names it.
  const ill = latest(); ill.wish = brought('v1.1.0'); ill.to('all')
  ok(seconds(goesBack(ill)) >= 60, 'a version that people left does not start again')
  // They had brought in the good one, a long time ago.
  const well = latest(); well.wish = brought('v1.0.0'); well.state = { ...well.state, main: well.wish, healthy: [well.wish] }
  well.wish = release('v1.1.0'); goesBack(well.to('ten')); well.wish = brought('v1.0.0')
  ok(seconds(well) >= 60, 'the good version is there already')
  // Git still names what people left, and the platform changed something about it meanwhile.
  const anew = goesBack(until('ten')); anew.wish = { ...brought('v1.1.0'), id: 'v1.1.0 anew' }
  ok(seconds(anew) >= 60, 'new content of what people left does not start either')
  // Two versions went back, one after the other, and they bring in the first of them once more.
  const twice = goesBack(until('ten')); twice.wish = release('v1.2.0'); goesBack(twice.to('ten')); twice.wish = brought('v1.1.0')
  ok(seconds(twice) >= 60, 'what went back does not start again before Git has named the good version')
  // They bring in another one now. It does not wait either for a program of the old version that is down.
  for (const [step, facts] of [['ten', {}], ['settling', { mainReady: false }]] as const) {
    const now = goesBack(until(step), facts); now.wish = brought('v1.2.0')
    ok(seconds(now) <= 20, step); now.run(0.1)
    deepEqual([now.state.step, now.state.next!.version], ['starting', 'v1.2.0'], step)
  }
})

test('A release brings a new worker and a new page, and somebody goes back: the worker stops at once, and the page answers for one minute more', () => {
  const world = latest(), kinds = { api: 'answers', sender: 'worker' }
  world.wish = release('v1.1.0', { ...kinds, mailer: 'worker', nightly: 'job', web: 'answers' })
  world.to('ten')
  const main = (name: string) => linesOf(world.state, name).main
  deepEqual(['mailer', 'nightly', 'web'].map(main), ['mailer-v1.1.0', 'nightly-v1.1.0', 'web-v1.1.0'])
  goesBack(world)
  deepEqual(['mailer', 'nightly', 'web', 'api', 'sender'].map(main), [undefined, undefined, 'web-v1.1.0', 'api-v1.0.0', 'sender-v1.0.0'])
  while (world.state.next) world.run(0.1)
  deepEqual(['mailer', 'nightly', 'web', 'api'].map(main), [undefined, undefined, undefined, 'api-v1.0.0'])
})

/** Plays releases with real cell files, and writes down what the cell maker makes of each line at each look. */
class Lines extends World {
  cell: Cell; copies = new Map<string, number>(); seen: string[] = []
  #ran = new Map<string, { at: number; of: string }>()
  constructor(cell: Cell) { super(frozen(cell)); this.cell = cell; this.run(12) }
  git(cell: Cell): this { this.cell = cell; this.wish = frozen(cell); return this }
  get back(): object { return JSON.parse(this.#made().find(thing => thing.kind === 'ProjectReleaseBinding')!.spec.environmentConfigs.back) }
  line(name: string): string { const { state, releaseName, componentTypeEnvironmentConfigs: { copies } } = this.#made().find(thing => thing.kind === 'ReleaseBinding' && thing.metadata.name === `refunds-${name}-production`)!.spec; return state === 'Undeploy' ? 'gone' : `${copies} of ${releaseName}` }
  #made() { return bind(this.cell, this.wish, this.state, shared, placeOf(this.cell)) }
  override take(turn: Turn): void {
    super.take(turn)
    for (const { kind, metadata: { name }, spec } of this.#made()) {
      if (kind !== 'ReleaseBinding') continue
      const { copies } = spec.componentTypeEnvironmentConfigs, had = this.#ran.get(name)
      if (spec.state === 'Active' && copies > 0) this.#ran.set(name, { at: this.now, of: spec.releaseName })
      // Its copies were told to end. They run for up to a minute more, and OpenRiti takes the network rules away together with the line.
      else if (spec.state !== 'Active' && had && this.now - had.at < 60_000) this.seen.push(`${name} at the step ${this.state.step}: its rules are gone ${(this.now - had.at) / 1000} s after its copies had to end`)
    }
  }
}
/** v1.2.0 has a page, a worker and a job that v1.1.0 does not have, and no `sender` and no `help` any more. */
const [one, two] = [refunds({}, '1'), refunds({}, '2')]
one.components.help = { type: 'web 3.1.0', copies: 1 }
delete two.components.sender
two.components.web = { type: 'web 3.1.0', copies: 2 }; two.components.mailer = { ...one.components.sender! }; two.components.nightly = { type: 'job 1.3.0', schedule: '30 2 * * *', objectives: { within: '45 minutes' } }

test('A line loses its network rules only when its copies have ended: after a release, on every way back, and also for a component that only one of the two versions has', () => {
  const steps = ['starting', 'ten', 'fifty', 'all', 'settling', 'moving', 'latest']
  for (const [from, to] of [[one, two], [two, one], [refunds({}, '1'), refunds({}, '2')]] as const) for (const step of steps) {
    const world = new Lines(from).git(to).to('starting'); if (step !== 'starting') world.to(step)
    const about = `${from.version} to ${to.version}, back at ${step}`
    goesBack(world); if (step === 'latest') equal(world.state.step, 'returning', about)
    world.to('latest').run(3)
    deepEqual([world.state.main!.version, world.seen], [from.version, []], about)
    deepEqual(world.back, {}, `${about}: nobody is offered the version that went back, though its line is still there`)
    // The next release ends well, and nothing of the one that went back is left.
    world.git(from).run(1); world.git(refunds({}, '3')).run(1).to('latest').run(3)
    deepEqual([world.state.main!.version, world.seen], ['v1.3.0', []], about)
  }
})

test('Somebody goes back after the release had ended: when the way back has ended, the lines go of what only the left version has', () => {
  const world = goesBack(new Lines(one).git(two).to('starting').to('latest')), only = ['mailer', 'web', 'nightly']
  match(world.line('mailer'), /^0 of /)
  world.to('latest').run(3)
  deepEqual([world.state.main!.version, only.map(name => world.line(name)), world.seen], ['v1.1.0', ['gone', 'gone', 'gone'], []])
  deepEqual(Object.keys(goesBack(new Lines(one).git(two).to('ten')).state.ended!.parts), ['api', 'mailer'], 'what only the good version has runs on, and nothing of it ends')
})

test('The platform changes something about a version that brought a page: the version before does not have that page, and its second line keeps the network rules all the same', () => {
  const page = refunds({}, '2'); page.components.web = { type: 'web 3.1.0', copies: 2 }
  const again = structuredClone(page); again.components.web!.settings = { THEME: 'light' }
  const world = new Lines(refunds({}, '1')).git(page).to('starting').to('latest').run(1).git(again).to('starting').to('latest').run(3)
  deepEqual([world.state.healthy.map(one => one.version), world.line('web-next'), world.seen], [['v1.2.0', 'v1.1.0', 'v1.2.0'], `0 of ${frozen(again).parts.web!.next}`, []])
  deepEqual(world.back, { api: 'next', sender: 'next' })
})

test('After going back the second line keeps the very version that ran there, without a copy, until the next release', () => {
  const [old, left] = [refunds({}, '1'), refunds({}, '2')], [was, fresh] = [frozen(old).parts, frozen(left).parts]
  const world = new Lines(old).git(left).to('ten')
  deepEqual([world.line('api-next'), world.line('sender-next')], [`3 of ${fresh.api!.next}`, `1 of ${fresh.sender!.next}`])
  goesBack(world)
  deepEqual([world.line('api-next'), world.line('sender-next')], [`3 of ${fresh.api!.next}`, `0 of ${fresh.sender!.next}`], 'the worker stops at once, and the api a minute after its last call')
  world.to('latest').run(60)
  deepEqual([world.line('api'), world.line('api-next'), world.line('sender-next')], [`3 of ${was.api!.main}`, `0 of ${fresh.api!.next}`, `0 of ${fresh.sender!.next}`])
  world.take(ask(world.state, { id: 'y', do: 'rollback', by: 'chloe' }, world.get()))
  match(world.said.at(-1)!, /there is no earlier healthy version to go back to/)
  world.take(ask(world.state, { id: 'z', do: 'retire', by: 'chloe' }, world.get()))
  deepEqual([world.line('api'), world.line('api-next')], [`0 of ${was.api!.main}`, `0 of ${fresh.api!.next}`])
  // From 50 of 100 calls on every copy of the worker runs in the first line. The one beside them may have been told to end a moment ago.
  equal(goesBack(new Lines(old).git(left).to('fifty')).line('sender-next'), `0 of ${fresh.sender!.next}`)
  // Somebody goes back after a release had ended: there the good version itself had run in the second line.
  const later = goesBack(new Lines(old).git(left).to('starting').to('latest')).to('latest')
  deepEqual([later.line('api'), later.line('api-next')], [`3 of ${was.api!.main}`, `0 of ${was.api!.next}`])
})

test('A worker that only the version has that people left: it stops at once, its line stays without a copy until the way back has ended, and then the line goes too', () => {
  const world = goesBack(new Lines(one).git(two).to('fifty')), { mailer, web } = frozen(two).parts
  deepEqual([world.line('mailer'), world.line('nightly'), world.line('web')], [`0 of ${mailer!.main}`, 'gone', `2 of ${web!.main}`], 'a job has no copies to take away, and a page answers for one minute more')
  world.to('latest').run(3)
  equal(world.line('mailer'), 'gone')
  throws(() => world.line('mailer-next'), 'it never had a second line, so it gets none now')
  equal(new Lines(one).git(two).to('starting').to('latest').line('mailer-next'), 'gone', 'nor does it get one when the release ends well')
  // Only the api changes. The worker runs on in the first line, and there is nothing of it to end in the second.
  const other = refunds({}, '1'); other.components.api!.settings = { REFUND_WINDOW_DAYS: 90 }
  const half = goesBack(new Lines(refunds({}, '1')).git(other).to('ten')).to('latest')
  deepEqual([half.line('api-next'), half.line('sender-next')], [`0 of ${frozen(other).parts.api!.next}`, 'gone'])
  equal(linesOf(world.state, 'mailer').kind, 'worker')
  ok(!Object.hasOwn(world.state.ended!.parts, 'web'), 'nobody takes the page away yet (tasks.md, 6.6)')
})

test('A use of the emergency key counts as long as what it did still holds, and never for a later release', () => {
  const at = (world: World) => new Date(world.now - 1000).toISOString()
  const world = until('ten')
  world.state = { ...world.state, uses: [{ do: 'back', who: 'chloe', at: at(world) }] }
  world.take(ask(world.state, { id: '', do: 'gone-back', by: 'chloe' }, world.get())); world.run(3)
  deepEqual([world.state.step, world.state.uses.length], ['latest', 1], 'Git still names v1.1.0')
  world.wish = release('v1.0.0'); world.run(0.5)
  deepEqual(world.state.uses, [])
  const stopped = latest()
  stopped.state = { ...stopped.state, uses: [{ do: 'stop', who: 'chloe', at: at(stopped) }] }
  stopped.take(ask(stopped.state, { id: '', do: 'pause', by: 'chloe' }, stopped.get())); stopped.run(3)
  equal(stopped.state.uses.length, 1)
  stopped.take(ask(stopped.state, { id: 'r', do: 'resume', by: 'chloe' }, stopped.get())); stopped.run(0.5)
  deepEqual(stopped.state.uses, [])
  // It found nothing to go back to. Without it here, the next look would take the same use for a new one.
  const none = latest()
  none.state = { ...none.state, uses: [{ do: 'back', who: 'chloe', at: at(none) }] }
  none.take(ask(none.state, { id: '', do: 'gone-back', by: 'chloe' }, none.get())); none.run(1)
  deepEqual([none.state.left, none.state.uses.length], ['', 1])
})

test('In the last minute of a release the words are true: late doors have followed, and the reason for going back stays as it was said', () => {
  const late = until('moving')
  late.facts = { shared: false }; late.run(7)
  equal(late.said.at(-1), 'v1.1.0 runs in both lines, and the doors do not follow. OpenRiti may be silent')
  late.facts = {}; late.run(0.2)
  deepEqual([late.state.step, late.said.at(-1)], ['moving', 'v1.1.0 runs in both lines. The second one goes a minute after its last call'])
  const back = until('ten')
  back.facts = { calls: { api: { old: count(1350, 2), fresh: count(150, 6), goal: 0.5 } } }; back.run(1.5)
  back.facts = {}
  while (back.state.next) { match(back.said.at(-1)!, /^every call goes back to v1\.0\.0, because api failed 6 of 150 calls/); back.run(0.1) }
  equal(back.state.step, 'latest')
})

test('The first line cannot start the new version: it says what it waits for, and after ten minutes every call goes back', () => {
  const world = until('settling')
  world.facts = { mainReady: false }; world.run(9)
  deepEqual([world.state.step, world.said.at(-1)], ['settling', 'v1.1.0 has every call, and the old copies change to it too'])
  world.run(2)
  match(world.said.at(-1)!, /every call goes back to v1.0.0, because its programs do not stay up/)
  world.facts = {}; world.run(2)
  deepEqual([world.state.step, world.state.main!.version, world.state.next], ['latest', 'v1.0.0', null])
  const fails = until('settling')
  fails.facts = { mainReady: false, calls: { api: { old: count(0), fresh: count(500, 20), goal: 0.5 } } }; fails.run(1)
  equal(fails.state.step, 'back')                                              // and it is still compared
  const blind = until('settling')
  blind.facts = { mainReady: false, figures: false }; blind.run(1)
  deepEqual([blind.state.step, blind.state.share, linesOf(blind.state, 'api').main], ['silent', 0, 'api-v1.0.0'])
})

test('Somebody went back after a release: the good version keeps every call, however long its first line needs', () => {
  const world = latest()
  world.wish = release('v1.1.0'); world.run(60)
  const order = (id: string) => world.take(ask(world.state, { id, do: 'rollback', by: 'chloe' }, world.get()))
  order('b')
  while (world.state.step !== 'settling') world.run(0.1)
  world.facts = { mainReady: false, figures: false, calls: { api: { old: count(0), fresh: count(500, 50), goal: 0.5 } } }; world.run(30)
  order('c')
  match(world.said.at(-1)!, /it goes back to v1.0.0 already/)
  deepEqual([world.state.step, world.state.next!.version, world.state.share, world.state.asked], ['settling', 'v1.0.0', 100, 'c'])
  world.facts = {}; world.run(2)
  deepEqual([world.state.step, world.state.main!.version], ['latest', 'v1.0.0'])
})

test('The platform changes something about today\'s version: going back still leads to the version before', () => {
  /** The same version and image with other content, as after a change of a type or of the store of images. */
  const again = (version: string): Release => ({ ...release(version), id: `${version} again`, parts: release(`${version} again`).parts })
  const order = (world: World) => world.take(ask(world.state, { id: 'b', do: 'rollback', by: 'chloe' }, world.get()))
  const world = latest()
  world.wish = release('v1.1.0'); world.run(60); world.wish = again('v1.1.0'); world.run(60)
  deepEqual([world.state.main!.id, world.state.healthy.map(r => r.id)], ['v1.1.0 again', ['v1.1.0 again', 'v1.0.0', 'v1.1.0']])
  order(world)
  equal(world.state.next!.version, 'v1.0.0')
  const only = latest()                                                         // there never was another version
  only.wish = again('v1.0.0'); only.run(60); order(only)
  deepEqual([only.state.next!.id, only.said.at(-1)], ['v1.0.0', 'v1.0.0 as it ran before the platform changed something starts beside v1.0.0, then every call goes to it (chloe)'])
})

test('Prometheus does not answer for a while: nothing moves on, and nobody calls that "too few calls"', () => {
  const world = until('ten')
  world.facts = { calls: undefined, blind: 30 }; world.run(12)
  deepEqual([world.state.step, world.said.at(-1)], ['ten', 'v1.1.0 gets 10 of 100 calls'])
  world.facts = { calls: undefined, blind: 90 }; world.run(0.1)
  match(world.said.at(-1)!, /Prometheus gives no answer/)
  world.facts = { calls: undefined, figures: false }; world.run(0.1)
  deepEqual([world.state.step, world.state.share], ['silent', 0])
})
