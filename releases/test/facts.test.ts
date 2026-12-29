import { deepEqual, equal, match, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { placeOf, wishOf } from '../../cells/cells.ts'
import type { Release, State, Thing } from '../../cells/cells.ts'
import { callsOf, figuresCome, laterThan, runOf, standingOf } from '../facts.ts'
import type { Seen } from '../facts.ts'
import { worse } from '../releases.ts'
import { cellNamespace } from '../../cells/names.ts'
import { Counters, answer } from './promql.ts'
import { frozen, refunds, running } from '../../cells/test/world.ts'

const old = refunds({}, '1'), cell = refunds({}, '2')
const state: State = { ...running(old), next: frozen(cell), step: 'ten', share: 10, workers: 'one', since: '2026-12-25T01:00:00Z' }
const wish = wishOf(cell, frozen(cell), placeOf(cell))
const said = (type: string, generation = 2) => ({ type, status: 'True', observedGeneration: generation })

/** The platform cluster, when everything is as the state says. */
function world(): Seen {
  const seen: Seen = { bindings: new Map(), doors: new Map(), rendered: new Map() }
  const add = (name: string, releaseName: string) => {
    seen.bindings.set(name, { apiVersion: '', kind: '', metadata: { name, uid: name, generation: 2 }, spec: { releaseName }, status: { conditions: [said('Ready')] } })
    seen.rendered.set(name, { apiVersion: '', kind: '', metadata: { name, generation: 2 }, status: { conditions: [said('ResourcesApplied')], resources: [{ kind: 'Service', healthStatus: 'Healthy' }, { kind: 'Deployment', healthStatus: 'Healthy', status: { replicas: 3, availableReplicas: 3 } }] } })
  }
  for (const part of ['api', 'sender']) { add(`refunds-${part}-production`, frozen(old).parts[part].main); add(`refunds-${part}-next-production`, frozen(cell).parts[part].next) }
  for (const door of ['refunds-api', 'refunds-api-card-processor']) {
    seen.doors.set(`${door}-production`, { apiVersion: '', kind: '', metadata: { name: door, generation: 2 }, spec: { backendOverrides: [{ name: 'main', weight: 90 }, { name: 'next', weight: 10 }] }, status: { conditions: [said('Ready')] } })
  }
  return seen
}

test('Everything is up only when OpenRiti says it about the release that runs now', () => {
  deepEqual(standingOf(state, wish, world()), { engine: true, mainReady: true, mainAnswers: true, nextReady: true, nextAnswers: true, nextStill: true, shared: true })
  const spoil = (change: (seen: Seen) => void) => { const seen = world(); change(seen); return standingOf(state, wish, seen) }
  equal(spoil(s => { s.bindings.get('refunds-api-next-production')!.spec.releaseName = 'another' }).nextReady, false)
  equal(spoil(s => { s.bindings.get('refunds-api-next-production')!.metadata.generation = 3 }).nextReady, false)
  equal(spoil(s => { s.rendered.get('refunds-sender-next-production')!.metadata.generation = 3 }).nextReady, false)          // Ready is about the one before
  equal(spoil(s => { s.rendered.get('refunds-api-production')!.status.resources[1].healthStatus = 'Degraded' }).mainReady, false)
  equal(spoil(s => { s.doors.get('refunds-api-production')!.spec.backendOverrides[1].weight = 0 }).shared, false)
  equal(spoil(s => { s.doors.delete('refunds-api-card-processor-production') }).shared, false)
})

test('A program that is down and an OpenRiti that is silent are not the same', () => {
  const spoil = (change: (seen: Seen) => void) => { const seen = world(); change(seen); return standingOf(state, wish, seen).engine }
  equal(spoil(s => { s.rendered.get('refunds-api-production')!.status.resources[1].healthStatus = 'Degraded' }), true)
  equal(spoil(s => { s.bindings.get('refunds-api-next-production')!.metadata.generation = 3 }), false)                       // not looked at yet
  equal(spoil(s => { s.doors.get('refunds-api-production')!.metadata.generation = 3 }), false)
  equal(spoil(s => { s.rendered.get('refunds-api-production')!.metadata.generation = 3 }), false)                            // not written into the app's cluster yet
  equal(spoil(s => { s.rendered.get('refunds-api-production')!.status.conditions = [{ type: 'ResourcesApplied', status: 'False', reason: 'ApplyFailed', observedGeneration: 2 }] }), false)  // the link is broken
})

test('A paused job does not hold up a release', () => {
  const seen = world()
  seen.bindings.get('refunds-sender-production')!.status = {}
  equal(standingOf(state, wish, seen).mainReady, false)
  equal(standingOf({ ...state, paused: ['sender'] }, wish, seen).mainReady, true)
})

test('After going back only the old version counts: a component that it does not have may be the very one that did not start', () => {
  const more = refunds({}, '2'); more.components.mailer = { ...more.components.sender }; more.components.web = { ...more.components.api, openTo: [] }
  const next = frozen(more), seen = world(), about = wishOf(more, next, placeOf(more))
  const down = (name: string, releaseName: string) => { seen.bindings.set(name, { apiVersion: '', kind: '', metadata: { name, uid: name, generation: 2 }, spec: { releaseName }, status: { conditions: [said('Ready')] } }); seen.rendered.set(name, { apiVersion: '', kind: '', metadata: { name, generation: 2 }, status: { conditions: [said('ResourcesApplied')], resources: [{ kind: 'Deployment', healthStatus: 'Degraded' }] } }) }
  down('refunds-web-production', next.parts.web.main); down('refunds-mailer-production', next.parts.mailer.main)
  equal(standingOf({ ...state, next }, about, seen).mainReady, false, 'while it is on its way, everything of it has to run')
  equal(standingOf({ ...state, next, step: 'back', share: 0 }, about, seen).mainReady, true)
  seen.rendered.get('refunds-api-production')!.status.resources[1].healthStatus = 'Degraded'
  equal(standingOf({ ...state, next, step: 'back', share: 0 }, about, seen).mainReady, false, 'the old version itself still counts')
})

test('Git names a door of a program that runs nowhere, and that door never gets ready: neither a way back nor the end of a release waits for it', () => {
  const more = refunds({}, '2'); more.components.web = { ...more.components.api, openTo: [] }
  const next = frozen(more), about = wishOf(more, next, placeOf(more)), before = frozen(old)
  const doors = (share: number): Seen => { const seen = world(); for (const { spec } of seen.doors.values()) spec.backendOverrides = [{ name: 'main', weight: 100 - share }, { name: 'next', weight: share }]; return seen }
  ok(Object.values(about.doors).includes('web'), 'Git names the page, and nothing in the cluster has it')
  // v1.1.0 brought the page, and people left it.
  equal(standingOf({ ...state, next }, about, world()).shared, false, 'while it is on its way, its page has to be there')
  equal(standingOf({ ...state, next, step: 'back', share: 0, healthy: [before] }, about, doors(0)).shared, true)
  equal(standingOf({ ...state, main: next, next: before, step: 'returned', share: 100, healthy: [before] }, about, doors(100)).shared, true)
  equal(standingOf({ ...state, next, step: 'back', share: 0, healthy: [before] }, about, doors(10)).shared, false, 'the doors of the version that people get back do count')
  // A mended version brings the page, and waits for its turn.
  equal(standingOf({ ...state, step: 'moving', share: 0 }, about, doors(0)).shared, true)
})

test('What answers calls is seen by itself, in each line: a worker that is down is no reason to think that nobody answers', () => {
  const down = (name: string, about: State = state, seen = world()) => { seen.rendered.get(`refunds-${name}-production`)!.status.resources[1].healthStatus = 'Degraded'; const { mainReady, mainAnswers, nextReady, nextAnswers } = standingOf(about, wish, seen); return { mainReady, mainAnswers, nextReady, nextAnswers } }
  deepEqual(down('sender'), { mainReady: false, mainAnswers: true, nextReady: true, nextAnswers: true })
  deepEqual(down('api'), { mainReady: false, mainAnswers: false, nextReady: true, nextAnswers: true })
  deepEqual(down('api-next'), { mainReady: true, mainAnswers: true, nextReady: false, nextAnswers: false })

  // Somebody goes back after a release, and the first line changes to the good version. It is not up there yet, and the second line answers every call.
  const back: State = { ...state, main: frozen(cell), next: frozen(old), step: 'settling', share: 100, mainHasNext: true, workers: 'new', healthy: [frozen(old)] }, [good, left] = [frozen(old).parts, frozen(cell).parts]
  const changes = (): Seen => { const seen = world(); for (const part of ['api', 'sender']) { seen.bindings.get(`refunds-${part}-production`)!.spec.releaseName = good[part]!.main; seen.bindings.get(`refunds-${part}-next-production`)!.spec.releaseName = good[part]!.next } return seen }
  deepEqual(down('api', back, changes()), { mainReady: false, mainAnswers: false, nextReady: false, nextAnswers: true }, 'so `nextReady` alone would say that nobody answers')
  ok(left.api!.main !== good.api!.main)

  // The version that people get back has a page that the other one had dropped. Such a page has no second line, so it answers in the first one or not at all.
  const more = refunds({}, '1'); more.components.web = { ...more.components.api, openTo: [] }
  const page = frozen(more), seen = changes(), name = 'refunds-web-production', like = (thing: Thing): Thing => ({ ...structuredClone(thing), metadata: { name, uid: name, generation: 2 } })
  seen.bindings.set(name, { ...like(seen.bindings.get('refunds-api-production')!), spec: { releaseName: page.parts.web!.main } }); seen.rendered.set(name, like(seen.rendered.get('refunds-api-production')!))
  deepEqual(down('web', { ...back, next: page, healthy: [page] }, seen), { mainReady: false, mainAnswers: false, nextReady: false, nextAnswers: false })
})

test('One copy of three is away: OpenRiti calls the program ill, and all the same nobody calls in vain', () => {
  const back: State = { ...state, main: frozen(cell), next: frozen(old), step: 'settling', share: 100, mainHasNext: true, workers: 'new', healthy: [frozen(old)] }, good = frozen(old).parts
  const changes = (): Seen => { const seen = world(); for (const part of ['api', 'sender']) { seen.bindings.get(`refunds-${part}-production`)!.spec.releaseName = good[part]!.main; seen.bindings.get(`refunds-${part}-next-production`)!.spec.releaseName = good[part]!.next } return seen }
  const spoil = (name: string, change: (binding: Thing, made: Thing, program: any) => void, about = back) => { const seen = changes(), made = seen.rendered.get(name)!; change(seen.bindings.get(name)!, made, made.status.resources[1]); const { engine, nextAnswers, nextStill } = standingOf(about, wish, seen); return { engine, nextAnswers, nextStill } }
  const api = 'refunds-api-next-production', copies = (n?: number) => (_: Thing, __: Thing, program: any) => { program.healthStatus = 'Progressing'; program.status = { replicas: 3, ...(n === undefined ? {} : { availableReplicas: n }) } }
  deepEqual(spoil(api, copies(2)), { engine: true, nextAnswers: false, nextStill: true })
  deepEqual(spoil(api, copies(1)), { engine: true, nextAnswers: false, nextStill: true })
  deepEqual(spoil(api, copies()), { engine: true, nextAnswers: false, nextStill: false }, 'Kubernetes leaves the number out when it is 0')
  deepEqual(spoil('refunds-sender-next-production', copies()), { engine: true, nextAnswers: true, nextStill: true }, 'nobody calls a worker')
  deepEqual(spoil('refunds-api-production', copies()), { engine: true, nextAnswers: true, nextStill: true }, 'the first line has no calls')
  deepEqual(spoil(api, copies(), { ...back, paused: ['api'] }), { engine: true, nextAnswers: true, nextStill: true }, 'somebody has paused it')
  deepEqual(spoil(api, (_, __, program) => { program.healthStatus = 'Suspended'; program.status = {} }), { engine: true, nextAnswers: true, nextStill: true }, '`copies: 0` in its file: it is not here yet, so nobody misses it')
  // What OpenRiti says is about another version, or about the time before the last change.
  equal(spoil(api, binding => { binding.spec.releaseName = 'another' }).nextStill, false)
  deepEqual(spoil(api, (_, made) => { made.metadata.generation = 3 }), { engine: false, nextAnswers: false, nextStill: false })
  equal(spoil(api, (_, made) => { made.status.resources = [] }).nextStill, false, 'nothing of it is in the cluster yet')

  // A page that is the same in both versions has no second line, so its copies in the first one count. One that only the version has that people leave says nothing about the good one.
  const web = (which: 'both' | 'left', away: boolean, more: Partial<State> = {}) => {
    const name = 'refunds-web-production', add = (one: typeof old) => { const more = structuredClone(one); more.components.web = { ...more.components.api!, openTo: [] }; return frozen(more) }
    const page = add(old).parts.web!, left = frozen(cell), next = frozen(old), seen = changes(), like = (thing: Thing): Thing => ({ ...structuredClone(thing), metadata: { name, uid: name, generation: 2 } })
    left.parts.web = page; if (which === 'both') next.parts.web = page
    seen.bindings.set(name, { ...like(seen.bindings.get('refunds-api-production')!), spec: { releaseName: page.main } }); const made = like(seen.rendered.get('refunds-api-production')!); seen.rendered.set(name, made)
    if (away) { made.status.resources[1].healthStatus = 'Degraded'; made.status.resources[1].status = {} }
    const { nextAnswers, nextStill } = standingOf({ ...back, main: left, next, healthy: [next], ...more }, wish, seen); return [nextAnswers, nextStill]
  }
  deepEqual([web('both', false), web('both', true), web('left', true)], [[true, true], [false, false], [true, true]])
  // On the way back the first line still has all of the version that people leave, and this page of it may be the very reason.
  deepEqual([web('left', true, { step: 'returning', mainHasNext: false }), web('both', true, { step: 'returning', mainHasNext: false })], [[true, true], [false, false]])
})

test('The questions name both lines, the time of the step, and the end that counts', async () => {
  const asked: string[] = []
  const answers: [string, number, le?: string][][] = [[['refunds-api', 1350], ['refunds-api-next', 150]], [['refunds-api', 2], ['refunds-api-next', 6]], [['refunds-api', 2]], [], [['refunds-api-next', 4]], [['refunds-api', 0.2], ['refunds-api-next', NaN]], [['refunds-api', 1350, '+Inf'], ['refunds-api-next', 150, '+Inf'], ['refunds-api', 1330, '0.5'], ['refunds-api-next', 147, '0.5']]]
  const calls = await callsOf(state, wish, new Date('2026-12-25T01:05:00Z'), async query => {
    asked.push(query)
    return answers[asked.length - 1].map(([line, value, le]) => ({ labels: { line, ...(le ? { le } : {}) }, value }))
  })
  deepEqual(calls, { api: { old: { all: 1350, bad: 2, slow: 0.2, late: 20 }, fresh: { all: 154, bad: 10, slow: 0, late: 3 }, goal: 0.5 } })
  match(asked[0], /destination_pod=~"\(refunds-api\|refunds-api-next\)-\[a-z0-9\]\+-\[a-z0-9\]\{5\}"/)
  match(asked[0], /offset 300s/)
  deepEqual(asked.map(question => /reporter="(server|client)"|(envoy)/.exec(question)!.slice(1).join('')), ['server', 'server', 'server', 'client', 'envoy', 'server', 'server'])
  match(asked[4], new RegExp(`envoy_cluster_name=~"${cellNamespace('refunds', 'production')}/\\(refunds-api\\|refunds-api-next\\)_`))
  const name = new RegExp('^(.+)-[a-z0-9]+-[a-z0-9]{5}$')
  deepEqual(['refunds-api-7d4b9c-x2x4z', 'refunds-api-next-7d4b9c-x2x4z'].map(pod => pod.match(name)![1]), ['refunds-api', 'refunds-api-next'])
})

/** What the controller would know five minutes into the step, when Prometheus reads these counters once a minute. */
async function counted(before: (c: Counters) => void, after: (c: Counters) => void) {
  const start = Date.parse(state.since) / 1000, counters = new Counters(cellNamespace('refunds', 'production'))
  before(counters); for (const minute of [-2, -1, 0]) counters.read(start + minute * 60)
  after(counters); for (const minute of [1, 2, 3, 4, 5]) counters.read(start + minute * 60)
  const { api } = await callsOf(state, wish, new Date((start + 310) * 1000), async query => answer(query, [...counters.series.values()], start + 310))
  return { old: [api.old.all, api.old.bad], fresh: [api.fresh.all, api.fresh.bad] }
}
const OLD = 'refunds-api-7d4b9c-x2x4z', NEW = 'refunds-api-next-5f6c7d-q8w9r'

test('Every call counts once, wherever the two programs run', async () => {
  deepEqual(await counted(() => {}, c => {
    c.calls(OLD, 900); c.calls(OLD, 703, { from: 'app on the same node' }); c.calls(OLD, 500, { from: 'gateway' })
    c.calls(NEW, 100); c.calls(NEW, 301, { from: 'app on the same node' }); c.calls(NEW, 50, { from: 'gateway' })
  }), { old: [2103, 0], fresh: [451, 0] })
})

test('A call that fails counts once, and one that never gets an answer counts too', async () => {
  deepEqual(await counted(() => {}, c => {
    c.calls(OLD, 1000)
    c.calls(NEW, 90, { from: 'app on the same node' }); c.calls(NEW, 4, { from: 'app on the same node', status: '500' }); c.calls(NEW, 6, { hangs: true }); c.calls(NEW, 3, { from: 'gateway', status: '503' })
  }), { old: [1000, 0], fresh: [103, 13] })
})

test('A call that the caller gave up counts as a failed one, though nobody ever answered it', async () => {
  deepEqual(await counted(c => c.sentOn(OLD, 8), c => {
    c.calls(OLD, 900); c.sentOn(OLD, 1)
    c.calls(NEW, 90); c.sentOn(NEW, 7); c.calls(NEW, 2, { status: '500' }); c.calls(NEW, 1, { hangs: true })
    c.sentOn(NEW, 3, { open: 3 })                                                                                       // nobody knows yet how these end
  }), { old: [901, 1], fresh: [100, 10] })
})

test('A page that never answers its visitors counts as a failed call, once the gateway gave up on it', async () => {
  deepEqual(await counted(c => c.calls(OLD, 2, { from: 'gateway', hangs: true }), c => {
    c.calls(OLD, 900, { from: 'gateway' }); c.calls(OLD, 1, { from: 'gateway', hangs: true })
    c.calls(NEW, 40, { from: 'gateway' }); c.calls(NEW, 1, { from: 'gateway', status: '500' }); c.calls(NEW, 9, { from: 'gateway', hangs: true })
  }), { old: [901, 1], fresh: [50, 10] })
})

test('The figures stay right when the gateway stands on the node of the program', async () => {
  deepEqual(await counted(() => {}, c => {
    c.calls(NEW, 200, { from: 'gateway on the same node' }); c.calls(NEW, 100); c.calls(NEW, 8, { hangs: true })
  }), { old: [0, 0], fresh: [308, 8] })
})

test('Only the calls of this step count, and a new program counts from its first call', async () => {
  deepEqual(await counted(c => { c.calls(OLD, 5000); c.calls(OLD, 70, { status: '500' }) }, c => { c.calls(OLD, 200); c.calls(NEW, 3, { status: '500' }) }), { old: [200, 0], fresh: [3, 3] })
})

test('While the new one starts, the last five minutes say how the old one does', async () => {
  const start = Date.parse(state.since) / 1000, counters = new Counters(cellNamespace('refunds', 'production'))
  for (let minute = -9; minute <= 0; minute++) { counters.calls(OLD, 80); counters.calls(OLD, 20, { status: '500' }); counters.read(start + minute * 60) }
  const { api } = await callsOf({ ...state, step: 'starting' }, wish, new Date((start + 20) * 1000), async query => answer(query, [...counters.series.values()], start + 20))
  deepEqual([api.old.all, api.old.bad, api.fresh.all], [500, 100, 0])
})

test('The time of 95 of 100 calls comes from the steps of the counter', async () => {
  const start = Date.parse(state.since) / 1000, cell = cellNamespace('refunds', 'production')
  const step = (le: string, value: number) => ({ labels: { __name__: 'hubble_http_request_duration_seconds_bucket', destination_namespace: cell, destination_pod: NEW, reporter: 'server', le }, points: [[start + 60, value]] as [number, number][] })
  const counted = async (goal: number) => (await callsOf(state, { ...wish, goals: { api: goal } }, new Date((start + 60) * 1000), async query => answer(query, [step('+Inf', 103), step('0.1', 80), step('0.5', 100), step('1.0', 103)], start + 60))).api.fresh
  const fresh = await counted(0.5)
  equal(fresh.slow.toFixed(3), '0.457')
  equal(fresh.late, 3)
  equal((await counted(0.3)).late, 3, 'the 20 answers between 0.1 and 0.5 seconds may all have been in time')
})

test('How many answers came later than the goal: the counter knows only its own steps, and an app may promise any time', () => {
  // 100 answers in 0.02 seconds, 40 between a quarter and half a second, and 10 that took two seconds.
  const steps: [number, number][] = [[Infinity, 150], [0.01, 0], [0.025, 100], [0.25, 100], [0.5, 140], [1, 140], [2.5, 150], [5, 150], [10, 150]], late = (goal: number) => laterThan(goal, steps)
  deepEqual([late(0.5), late(1), late(0.75)], [10, 10, 10], 'nobody took between half a second and one')
  deepEqual([late(0.25), late(0.3), late(0.4)], [50, 10, 10], 'nobody can say which of the 40 took longer than 0.3 seconds, so none of them counts')
  deepEqual([late(0.005), late(2), late(2.5)], [150, 0, 0])
  deepEqual([laterThan(12, [[10, 90], [Infinity, 100]]), laterThan(3600, steps), laterThan(0.5, [])], [0, 0, 0], 'past its last step nobody can say, and without a call nobody was late')
})

test('Figures come when every node was heard in the last five minutes', async () => {
  const node = (instance: string, points: [number, number][]) => ({ labels: { __name__: 'up', job: 'hubble-metrics', cluster: 'production', instance }, points })
  const come = (...nodes: ReturnType<typeof node>[]) => figuresCome('production', async query => answer(query, nodes, 1000))
  equal(await come(node('a', [[990, 1]]), node('b', [[800, 1], [990, 0]])), true)
  equal(await come(node('a', [[990, 1]]), node('b', [[800, 0], [990, 0]])), false)
  equal(await come(node('a', [[600, 1]])), false)
})

test('A job is healthy when it ended well in its time, not when it started', () => {
  const now = new Date('2026-12-25T03:20:00Z'), asked = '2026-12-25T02:28:00Z', start = '2026-12-25T02:30:00Z'
  const run = (cron?: any, at = now) => runOf(at, asked, 45 * 60, cron)
  equal(run({ lastScheduleTime: start, active: [{}] }, new Date('2026-12-25T02:50:00Z')), 'going')
  equal(run({ lastScheduleTime: start, active: [{}] }), 'bad')                                                      // still running after its time
  equal(run({ lastScheduleTime: start, lastSuccessfulTime: '2026-12-25T02:41:00Z' }), 'good')
  equal(run({ lastScheduleTime: start, lastSuccessfulTime: '2026-12-25T03:18:00Z' }), 'bad')                        // well, but too late
  equal(run({ lastScheduleTime: start }, new Date('2026-12-25T02:35:00Z')), 'bad')                                  // it ended, and not well
  equal(run({ lastScheduleTime: '2026-12-24T02:30:00Z', lastSuccessfulTime: '2026-12-24T02:31:00Z' }, new Date('2026-12-25T02:29:00Z')), 'going')      // that was the run before
})

test('After five minutes of a step, the last five minutes are counted by themselves too', async () => {
  const start = Date.parse(state.since) / 1000, counters = new Counters(cellNamespace('refunds', 'production')), end = start + 26 * 60 + 10
  for (let minute = 1; minute <= 26; minute++) { counters.calls(NEW, minute > 24 ? 480 : 500); if (minute > 24) counters.calls(NEW, 20, { status: '500' }); counters.read(start + minute * 60) }
  const asked: string[] = [], { api } = await callsOf({ ...state, step: 'all', share: 100 }, wish, new Date(end * 1000), async query => { asked.push(query); return answer(query, [...counters.series.values()], end) })
  deepEqual([api.fresh.all, api.fresh.bad, api.lately!.fresh.bad], [13000, 40, 40])
  ok(api.lately!.fresh.all <= 2500 && api.lately!.fresh.all >= 2000)
  equal(asked.length, 14)
  match(worse({ api }, { was: { api: 0.2 }, wasSlow: {} })!, /failed 40 of 2/)                                        // 40 of 13,000 alone would not be worse than 2 of 1,000
})

test('An app that has only a worker: then the worker counts, in each line', () => {
  const only = (cell: typeof old): Release => { const one = frozen(cell); return { ...one, parts: { sender: one.parts.sender! } } }, good = only(old), left = frozen(cell), away = { healthStatus: 'Progressing', status: { replicas: 1 } }, one = { healthStatus: 'Progressing', status: { replicas: 2, availableReplicas: 1 } }
  // Somebody goes back to a version without the api. That program still runs in the first line, and it says nothing about the good version.
  const about: State = { ...state, main: left, next: good, step: 'settling', share: 100, mainHasNext: true, workers: 'one', healthy: [good] }
  const see = (line: '' | '-next', program: object, more: Partial<State> = {}) => {
    const seen = world(); for (const which of ['', '-next'] as const) seen.bindings.get(`refunds-sender${which}-production`)!.spec.releaseName = good.parts.sender![which ? 'next' : 'main']
    Object.assign(seen.rendered.get(`refunds-sender${line}-production`)!.status.resources[1], program)
    const { mainAnswers, nextAnswers, nextStill } = standingOf({ ...about, ...more }, wish, seen); return { mainAnswers, nextAnswers, nextStill }
  }
  deepEqual(see('-next', {}), { mainAnswers: true, nextAnswers: true, nextStill: true })
  deepEqual(see('-next', away), { mainAnswers: true, nextAnswers: false, nextStill: false })
  deepEqual(see('-next', one), { mainAnswers: true, nextAnswers: false, nextStill: true })
  deepEqual(see('', away), { mainAnswers: false, nextAnswers: true, nextStill: true })
  deepEqual(see('-next', away, { next: frozen(old), healthy: [frozen(old)], paused: ['api'] }), { mainAnswers: true, nextAnswers: false, nextStill: false }, 'the good version has an api, and it is paused: then the worker is all that runs, so it counts too')
})
