// What is true right now: are the programs up, are the shares in place, how did the calls end, and how did a run end.
import { linesOf, namesIn, shareOf } from '../cells/cells.ts'
import type { Release, State, Thing, Wish } from '../cells/cells.ts'
import { cellNamespace } from '../cells/names.ts'
import { changing, goodOne, returns } from './releases.ts'
import type { Calls, Count, Facts } from './releases.ts'

/** What the platform cluster holds: bindings and doors by their names, and what OpenRiti made of a binding by the binding's uid. */
export type Seen = { bindings: Map<string, Thing>; doors: Map<string, Thing>; rendered: Map<string, Thing> }
export type Figures = (query: string) => Promise<{ labels: Record<string, string>; value: number }[]>

/** True, and said about the object as it stands now, not about the one before. */
const says = (thing: Thing | undefined, type: string) =>
  !!thing?.status?.conditions?.some((c: any) => c.type === type && c.status === 'True' && c.observedGeneration === thing.metadata.generation)

/** OpenRiti did not look at this yet, or could not write it into the app's cluster. That says nothing about the program. */
const unheard = (thing: Thing | undefined, made: Thing | undefined) => {
  const written = made?.status?.conditions?.find((c: any) => c.type === 'ResourcesApplied')
  return !thing?.status?.conditions?.some((c: any) => c.observedGeneration === thing.metadata.generation)
    || written?.reason === 'ApplyFailed' || (!!made && written?.observedGeneration !== made.metadata.generation)
}

export function standingOf(state: State, wish: Wish, seen: Seen): Pick<Facts, 'engine' | 'mainReady' | 'mainAnswers' | 'nextReady' | 'nextAnswers' | 'nextStill' | 'shared'> {
  let engine = true
  const look = (binding: string) => { const thing = seen.bindings.get(`${binding}-${wish.environment}`), made = seen.rendered.get(thing?.metadata.uid); return { thing, made, heard: !unheard(thing, made) } }
  const runs = (binding: string, release?: string) => {
    if (!release) return true
    const { thing, made, heard } = look(binding)
    if (!heard) engine = false
    // OpenRiti says Ready for a moment about the release before, so we also look at what it wrote into the app's cluster.
    const up = made?.status?.resources?.every((r: any) => r.kind !== 'Deployment' || ['Healthy', 'Suspended'].includes(r.healthStatus))
    return thing?.spec.releaseName === release && says(thing, 'Ready') && says(made, 'ResourcesApplied') && !!up
  }
  /** Does a single copy of it answer? OpenRiti calls a program healthy only while all of its copies are up: not while one moves to another computer, and not while the file has just asked for one more. A program with `copies: 0` is not here yet, so nobody misses it. */
  const still = (binding: string, release?: string) => {
    if (!release) return true
    const { thing, made, heard } = look(binding), all: any[] = made?.status?.resources ?? []
    return heard && thing?.spec.releaseName === release && all.length > 0 && all.every(r => r.kind !== 'Deployment' || r.healthStatus === 'Suspended' || r.status?.availableReplicas > 0)
  }
  // After going back only the old version counts. A component that it does not have may be the very one that did not start.
  const counts = (name: string) => state.step !== 'back' || !!state.main?.parts[name]
  const names = namesIn(state).filter(name => !state.paused.includes(name)).map(name => ({ full: `${wish.project}-${name}`, lines: linesOf(state, name), fresh: state.next?.parts[name]?.main, counts: counts(name) }))
  const main = names.map(n => !n.counts || runs(n.full, n.lines.main)), next = names.map(n => runs(`${n.full}-next`, n.lines.next))
  // Git can name doors of a program that runs nowhere: of a version that waits for its turn, or of the one that people left. They never get ready, and nothing here may wait for them.
  const good = state.step === 'back' || returns(state) ? goodOne(state) : undefined
  const doors = Object.entries(state.open ? wish.doors : {}).filter(([, name]) => (good ? good.parts[name] : linesOf(state, name).main)).map(([door, name]) => {
    const thing = seen.doors.get(`${door}-${wish.environment}`), share = shareOf(state, name)
    if (unheard(thing, seen.rendered.get(thing?.metadata.uid))) engine = false
    const weight = (line: string) => thing?.spec.backendOverrides?.find((b: any) => b.name === line)?.weight
    return weight('main') === 100 - share && weight('next') === share && says(thing, 'Ready')
  })
  // Nobody calls a worker or a job. So they hold nobody up, unless nothing else of the version runs.
  const quiet = (kind: string) => ['worker', 'job'].includes(kind)
  const answer = (version: Release | null, up: (i: number, second: boolean) => boolean) => {
    const called = Object.entries(version?.parts ?? {}).some(([name, { kind }]) => !quiet(kind) && !state.paused.includes(name))
    return names.every(({ lines }, i) => (called && quiet(lines.kind)) || up(i, !!lines.next))
  }
  return {
    engine, mainReady: main.every(up => up), mainAnswers: answer(goodOne(state), i => main[i]!), shared: doors.every(up => up),
    nextReady: names.every((n, i) => next[i] && (n.lines.main !== n.fresh || main[i])),
    // A component that is the same in both versions has no second line, so it answers in the main one. What only the other version has says nothing about this one.
    nextAnswers: answer(state.next, (i, second) => !names[i]!.fresh || (second ? next[i]! : main[i]!)),
    nextStill: answer(state.next, (i, second) => { const { full, fresh, lines } = names[i]!; return !fresh || (second ? still(`${full}-next`, lines.next) : still(full, lines.main)) }),
  }
}

/** What Kubernetes says about the CronJob of a component. OpenRiti copies it into the platform cluster. */
export function cronOf(wish: Wish, name: string, seen: Seen): any {
  const binding = seen.bindings.get(`${wish.project}-${name}-${wish.environment}`)
  return seen.rendered.get(binding?.metadata.uid)?.status?.resources?.find((r: any) => r.kind === 'CronJob')?.status
}

/** The end of the run that was asked for last. */
export function runOf(now: Date, asked: string, within: number, cron?: any): 'going' | 'good' | 'bad' {
  const start = Date.parse(cron?.lastScheduleTime ?? ''), end = Date.parse(cron?.lastSuccessfulTime ?? '')
  if (!(start >= Date.parse(asked))) return now.getTime() - Date.parse(asked) > 15 * 60_000 ? 'bad' : 'going'
  if (end >= start) return end - start <= within * 1000 ? 'good' : 'bad'
  const late = now.getTime() - start > (within + 60) * 1000
  return late || (!cron.active?.length && now.getTime() - start > 90_000) ? 'bad' : 'going'
}

/** Besides the whole step, the last five minutes are looked at by themselves. */
const LATELY = 300

/** The name of a pod without its last two pieces is the name of the line: refunds-api or refunds-api-next. */
const POD = '[a-z0-9]+-[a-z0-9]{5}'

/**
 * How much each counter grew. One that is new counts from 0. `increase` would miss its first calls, and one failed call alone for ever.
 * When Cilium starts again its counters do too. Then too few calls are counted for a while, and never too many.
 */
const grown = (counter: (when: string) => string, over: number, label = 'destination_pod', name = `(.+)-${POD}`) =>
  `label_replace(clamp_min(${counter('')} - (${counter(` offset ${over}s`)} or ${counter('')} * 0), 0), "line", "$1", "${label}", "${name}")`

/** Cilium's proxy counts the calls that it sent on, those that ended with an answer, and those that are still open. What is missing was given up by the caller. */
const givenUp = (which: string) => (when: string) => `(${['total', 'completed', 'active'].map(what => `envoy_cluster_upstream_rq_${what}{${which}}${when}`).join(' - ')})`

/**
 * How many answers surely came later than the goal. The counter knows only its own steps, such as 0.25 and 0.5 seconds, and can't tell the answers between two of them apart. So a goal of 0.3 seconds counts as 0.5 here.
 * Otherwise answers in time would count as late, and chance would send a good version back. Past the last step, 10 seconds, nobody can say, so it is none.
 */
export function laterThan(goal: number, steps: [end: number, calls: number][]): number {
  const all = steps.toSorted(([a], [b]) => a - b), known = all.find(([end]) => end >= goal)
  return known ? all.at(-1)![1] - known[1] : 0
}

/**
 * The calls to each line since the step began, and in the last five minutes, and how they ended.
 * The called end counts every call that got an answer once, whoever sent it. A call between apps that never got one, because the program hangs, stands only at the caller's end, with 5xx.
 * So the caller's end is asked for failures alone, and only what it has beyond the called end is added. A call through the gateway has no caller's end.
 * A caller of ours hangs up after two seconds, and no end counts a call without any answer. So the proxy between them is asked as well.
 * The gateway gives up after 15 seconds and counts that itself. Without it, a page that never answers its visitors would look like one that nobody opens.
 */
export async function callsOf(state: State, wish: Wish, now: Date, ask: Figures): Promise<Calls> {
  const names = changing(state)
  if (names.length === 0) return {}
  // While the new one starts there is only the old one to look at, so the last five minutes say how it does.
  const over = state.step === 'starting' ? LATELY : Math.max(30, Math.round((now.getTime() - Date.parse(state.since)) / 1000))
  const [whole, lately] = await Promise.all([within(over), over > LATELY + 30 ? within(LATELY) : undefined]), goalOf = (name: string) => wish.goals[name] ?? 1
  return Object.fromEntries(names.map(name => [name, { ...whole(name), goal: goalOf(name), ...(lately ? { lately: lately(name) } : {}) }]))

  async function within(seconds: number): Promise<(name: string) => { old: Count; fresh: Count }> {
    const lines = names.flatMap(name => [`${wish.project}-${name}`, `${wish.project}-${name}-next`]).join('|'), cell = cellNamespace(wish.project, wish.environment)
    const which = `destination_namespace="${cell}",destination_pod=~"(${lines})-${POD}"`
    const calls = (more: string) => ask(`sum by (line) (${grown(when => `hubble_http_requests_total{${which},${more}}${when}`, seconds)})`)
    const took = grown(when => `hubble_http_request_duration_seconds_bucket{${which},reporter="server"}${when}`, seconds)
    const [all, bad, badBetweenApps, badAtCaller, gone, slow, steps] = await Promise.all([
      calls('reporter="server"'),
      calls('reporter="server",status=~"5.."'),
      calls('reporter="server",status=~"5..",source_namespace!="openriti-data-plane"'),
      calls('reporter="client",status=~"5.."'),
      ask(`sum by (line) (${grown(givenUp(`envoy_cluster_name=~"${cell}/(${lines})_[0-9]+"`), seconds, 'envoy_cluster_name', '.+/(.+)_[0-9]+')} or ${grown(when => `envoy_cluster_upstream_rq_timeout{envoy_cluster_name=~"kube_${cell}_(${lines})_[0-9]+"}${when}`, seconds, 'envoy_cluster_name', 'kube_[^_]+_(.+)_[0-9]+')})`),
      ask(`histogram_quantile(0.95, sum by (line, le) (${took}))`),
      ask(`sum by (line, le) (${took})`)
    ])
    const value = (answer: Awaited<ReturnType<Figures>>, line: string) => {
      const found = answer.find(one => one.labels.line === line)?.value ?? 0
      return Number.isFinite(found) ? found : 0
    }
    const count = (line: string, goal: number): Count => {
      const unanswered = Math.max(0, value(badAtCaller, line) - value(badBetweenApps, line)) + value(gone, line)
      return { all: value(all, line) + unanswered, bad: value(bad, line) + unanswered, slow: value(slow, line), late: laterThan(goal, steps.filter(one => one.labels.line === line).map(({ labels, value }) => [labels.le === '+Inf' ? Infinity : Number(labels.le), value])) }
    }
    return name => ({ old: count(`${wish.project}-${name}`, goalOf(name)), fresh: count(`${wish.project}-${name}-next`, goalOf(name)) })
  }
}

/** Did the figures of the app's cluster arrive in the last five minutes, from every node? */
export async function figuresCome(cluster: string, ask: Figures): Promise<boolean> {
  const answer = await ask(`min(max_over_time(up{job="hubble-metrics",cluster="${cluster}"}[5m]))`)
  return answer[0]?.value === 1
}
