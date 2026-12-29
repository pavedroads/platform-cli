// What a release does next. It gets the state, the wish from Git and the facts, and gives the new state. It asks nobody.
import { OWNERS, former, linesOf, remember, sameVersion } from '../cells/cells.ts'
import type { Release, State, Use, Went } from '../cells/cells.ts'

/** Calls to one version. `slow`: the seconds in which 95 of 100 got their answer. `late`: how many got it later than the goal. */
export type Count = { all: number; bad: number; slow: number; late: number }
/** Both versions of one component since the step began, and in the last five minutes once the step is older than that. goal: seconds, from `within`. */
export type Calls = Record<string, { old: Count; fresh: Count; goal: number; lately?: { old: Count; fresh: Count } }>
export type Facts = {
  now: Date
  figures: boolean                                        // false: nothing came from this cluster for five minutes
  engine: boolean                                         // false: OpenRiti says nothing about this app, or can't reach its cluster
  mainReady: boolean                                      // the main line runs what it should run
  mainAnswers: boolean                                    // so does everything in it that answers calls. A worker or a job may be missing
  nextReady: boolean                                      // so does the second line, and what the new version already has in the main one
  nextAnswers: boolean                                    // everything that answers calls is up in the second line alone
  nextStill: boolean                                      // at least one copy of each of them is, so nobody there calls in vain
  shared: boolean                                         // every door has the shares of the state
  calls?: Calls                                           // by component. Missing: Prometheus did not answer just now
  blind?: number                                          // for how many seconds it has not answered
  runs: Record<string, 'going' | 'good' | 'bad'>         // the run of a job that was asked for last
  before: string[]                                        // the apps whose release has to end first, because the clusters carry no more at once
}
export type Turn = { state: State; say?: string }
const ORDERS = ['pause', 'resume', 'run', 'rollback', 'gone-back', 'go-on', 'retire'] as const
export type Ask = { id: string; do: (typeof ORDERS)[number]; part?: string; by: string }

const MINUTE = 60, FIVE = 5 * 60, TEN = 10 * 60, HALF_HOUR = 30 * 60, DAY = 24 * 60 * 60, CALLS = 200
const LATE = 45                      // figures arrive up to this many seconds late, so nobody looks at them earlier in a step
const UNDER_WAY = ['starting', 'ten', 'fifty', 'all', 'silent']
const passed = (now: Date, then: string) => (now.getTime() - Date.parse(then)) / 1000
/** London time, as everywhere else. */
const clock = (at: number): string => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })

/** Goes to the next step. Its time starts when everything is up. */
function go(state: State, facts: Facts, step: string, more: Partial<State> = {}, say?: string): Turn {
  const now = facts.now.toISOString()
  return { state: { ...state, step, since: now, ill: now, mute: false, falls: 0, unanswered: false, goOn: false, ...more }, say }
}

/** A line `paused` in Git counts like an order of a person. One that comes stops a part, and one that goes starts it again. */
export function fromGit(state: State, lines: string[], now: Date): State {
  const gone = state.lines.filter(name => !lines.includes(name)), at = now.toISOString()
  const paused = [...new Set([...state.paused.filter(name => !gone.includes(name)), ...lines])]
  if (state.step === 'retired' || (gone.length === 0 && paused.length === state.paused.length && lines.length === state.lines.length)) return state
  return { ...state, lines, paused, ...(gone.length > 0 ? { since: at, ill: at } : {}) }
}

/** Two owners brought it in while Pave was down, so it has no run record. It gets every call as soon as it is healthy. */
const urgent = (release: Release) => release.record === 'none'

/** How the old version did before it loses its calls: of 100 how many it failed, and in how many seconds it answered. */
function did(state: State, facts: Facts): Pick<State, 'was' | 'wasSlow'> {
  const had = Object.entries(facts.calls ?? {}).filter(([, { old }]) => old.all > 0)
  return {
    was: { ...state.was, ...Object.fromEntries(had.map(([name, { old }]) => [name, (100 * old.bad) / old.all])) },
    wasSlow: { ...state.wasSlow, ...Object.fromEntries(had.map(([name, { old }]) => [name, old.slow])) }
  }
}

/** Somebody goes back after a release had ended. Then the version in the second line is the good one, and it keeps every call. */
export const returns = (state: State): boolean => !!state.next && state.healthy[0]?.id === state.next.id
/** A release is on its way, and one person can end it: every call goes back to the old version. Pave asks this too, before it takes the wish down. */
export const canEnd = (state: State): boolean => !!state.next && !returns(state) && [...UNDER_WAY, 'settling', 'moving'].includes(state.step)

/** The version that people have, or get back. While somebody goes back after a release had ended, it stands in the second line. */
export const goodOne = (state: State): Release | null => (returns(state) ? state.next : state.main)

/** Does Git still name the version that people left? As long as it does, no content of it starts again. */
export const stillNamed = (state: State, wish: Release): boolean => !!state.left && wish.version === state.left && !sameVersion(wish, goodOne(state)!)

/**
 * Somebody went back to this version. Does it have every call again?
 * "late": it has what the doors can give it, and its programs did not come up where the other version ran too. So that one may still answer.
 */
export function hasCalls(state: State, image: string): 'yes' | 'late' | 'not yet' {
  if (goodOne(state)?.image !== image || state.step === 'returning') return 'not yet'
  if (state.paused.includes('*')) return 'yes'                            // nobody gets a call, and when the app goes on, they go to this version
  if (['back', 'returned'].includes(state.step) && state.ill) return 'not yet'          // the doors do not follow yet, or the main line
  return mayStill(state) ? 'late' : 'yes'
}

/** Who may still answer while the good version is not up again in the first line, in a sentence for people. While every call goes to the second line, nobody asks the first one. */
export const mayStill = (state: State): string | undefined => (state.mainMayHave && state.share < 100 ? `${goodOne(state)!.version} is not up again yet, so ${state.mainMayHave} may still answer` : undefined)

/** What somebody did with the emergency key, until Git names the good version again, or the app goes on. A use that changed nothing stays as well: without it the next look would take the same use for a new one. */
const holds = (state: State, { do: what, at }: Use): boolean => (what === 'back' ? !!state.left : state.paused.includes('*')) || !(Date.parse(at) < Date.parse(state.since))

/** One look at a release in production, every few seconds. When nothing is to be done, the state comes back as it was. */
export function production(kept: State, wish: Release, facts: Facts): Turn {
  if (kept.paused.includes('*') || kept.step === 'retired') return { state: kept }
  const uses = kept.uses.filter(use => holds(kept, use)), sure = !!kept.mainMayHave && facts.mainAnswers
  const state = sure || uses.length < kept.uses.length ? { ...kept, uses, mainMayHave: sure ? '' : kept.mainMayHave } : kept
  // The good version did come up again. The last words still say that another one may answer, so there are new ones. While every call goes back they say so only in its last minute.
  const again = `every call is with ${state.main?.version} again`
  if (sure && state.step === 'latest') return { state: resting(state, facts), say: again }
  if (sure && state.step === 'back' && !state.ill) return { state: { ...state, falls: facts.mainReady ? 0 : state.falls }, say: again }
  // Git names something else than the version that people left: the good one again, or already the mended one. That may start as soon as this way back has ended.
  const good = wish.id === goodOne(state)?.id
  if ((state.left && !stillNamed(state, wish)) || (good && state.refused.length > 0)) return { state: { ...state, left: '', ...(good ? { refused: [] } : {}) } }
  const ended = Object.keys(state.runs).find(name => state.runs[name].once !== '' && facts.runs[name] !== 'going')
  if (ended) return { state: { ...state, runs: { ...state.runs, [ended]: { ...state.runs[ended], once: '' } } }, say: `${ended}: the run by hand ended ${facts.runs[ended] === 'good' ? 'well' : 'badly'}` }
  const old = state.main?.version, fresh = state.next?.version
  const age = passed(facts.now, state.since)
  if (urgent(wish) && UNDER_WAY.includes(state.step) && wish.id !== state.next!.id) return back(state, facts, `the owners brought in ${wish.version}`, OWNERS)
  // What the owners brought in waits for this release to end, so nothing takes longer than it has to. When Git still names what people left, or what they have again, nobody waits.
  const hurry = urgent(wish) && !state.left && !state.refused.includes(wish.id) && wish.id !== (state.step === 'back' ? state.main : state.next)?.id

  switch (state.step) {
    case 'new':
      return go(state, facts, 'closed', { main: wish }, `${wish.version} starts. Nobody can call it until it was healthy for ten minutes`)
    case 'closed': {
      if (state.main!.id !== wish.id) return go(state, facts, 'closed', { main: wish })
      const look = standing(state, facts, facts.mainReady, Infinity)
      // It is up since this look, so its ten minutes begin here, and everybody can read when they end.
      if (typeof look === 'object') return state.ill && !look.state.ill && !urgent(wish) ? { ...look, say: `${old} runs. It stays closed for ten minutes, until ${clock(facts.now.getTime() + TEN * 1000)}, and then it gets every call` } : look
      return age < TEN && !urgent(wish) ? { state } : go(state, facts, 'latest', { open: true, healthy: [state.main!] }, `${old} ${urgent(wish) ? 'came in while Pave was down, and is healthy' : 'was healthy for ten minutes'}. It is open now`)
    }

    case 'latest':
      if (good || state.left || state.refused.includes(wish.id)) return { state: resting(state, facts) }
      if (facts.before.length > 0 && !urgent(wish)) return { state: resting(state, facts), say: `${wish.version} waits until the release of ${facts.before.join(' or ')} has ended` }
      return go(state, facts, 'starting', { next: wish, workers: 'one', was: {}, wasSlow: {} }, `${wish.version} starts beside ${old}`)
    case 'starting': {
      const look = standing(state, facts, facts.nextReady, TEN)
      if (look === 'lost') return back(state, facts, DOWN)
      if (look !== 'up') return look
      if (urgent(state.next!)) return go(state, facts, 'all', { share: 100, workers: 'new', ...did(state, facts) }, `${fresh} came in while Pave was down, and is healthy. It gets every call`)
      return facts.figures && facts.calls ? go(state, facts, 'ten', { share: 10 }, `${fresh} gets 10 of 100 calls`)
        : { state, say: `${fresh} is up, and waits: no figures arrive, so nobody could see whether it fails` }
    }

    case 'ten':
    case 'fifty':
    case 'all': {
      const look = watched(state, facts, facts.nextReady && facts.shared, FIVE)
      if (look !== 'up') return look
      if (!facts.calls && !urgent(state.next!)) return { state, say: (facts.blind ?? 0) > 60 ? BLIND : undefined }
      if (state.step === 'all') return age < HALF_HOUR ? { state } : go(state, facts, 'settling', { mainHasNext: true })
      const waits = changing(state).length > 0
      const calls = Object.values(facts.calls ?? {}).reduce((sum, c) => sum + c.fresh.all, 0)
      if (age < TEN) return { state }
      if (waits && calls < CALLS && !state.goOn) {
        return { state, say: age > DAY ? `${fresh} got fewer than ${CALLS} calls in a day. An approver has to say whether it goes on` : `${fresh} waits for calls: it got ${10 * Math.floor(calls / 10)} of the ${CALLS} that a step needs` }
      }
      return state.step === 'ten' && waits
        ? go(state, facts, 'fifty', { share: 50, workers: 'new', ...did(state, facts) }, `${fresh} gets 50 of 100 calls`)
        : go(state, facts, 'all', { share: 100, workers: 'new', ...did(state, facts) }, `${fresh} gets every call`)
    }

    // The second line has every call, and the first line changes to the same version. Its old programs stay until the new ones are up, so going back is as quick as before.
    case 'settling': {
      const waits = `${fresh} has every call, and the old copies change to it too`
      // Everybody can read it at once when nobody answers in the second line, and when somebody does again, however long this step still waits for the first one.
      const here = facts.engine && state.unanswered === facts.nextStill ? { ...state, unanswered: !facts.nextStill } : state
      if (returns(state)) {
        // What takes no calls holds nobody up for longer than a start takes: a worker can fall over a message that the other version wrote. And it never holds up what the owners bring in.
        if (facts.mainReady || (facts.mainAnswers && (hurry || age > TEN))) return go(state, facts, 'moving', { share: 0 })
        // The second line has every call meanwhile, and keeps it as long as one copy answers there. Copies move to other computers, and the owners can ask for more of them.
        // When none is left, nothing is left to wait for, and only a mended version can help. This step can go on for days, so falls that lie far apart are not added up.
        const look = standing(!here.ill && age > TEN ? { ...here, falls: 0 } : here, facts, facts.nextStill, hurry ? MINUTE : TEN)
        if (look === 'lost') { const may = mayHave(state, state.main!); return go(state, facts, 'moving', { share: 0, mainMayHave: may }, `${fresh} does not stay up, so ${may} may still answer`) }
        return look === 'up' ? { state: here, say: age > TEN ? `${fresh} has every call, and the old copies do not change to it. No other version can start until they do` : waits } : { ...look, say: look.say ?? waits }
      }
      const look = watched(here, facts, facts.mainReady && facts.nextReady, TEN)
      return look === 'up' ? go(state, facts, 'moving', { share: 0 }) : look.say ? look : { ...look, say: waits }
    }
    // Both lines run the new version, so it does not matter which one a call reaches. Or somebody went back, and it is up in neither of them.
    case 'moving': {
      const may = mayStill(state)
      if (!facts.shared) return { state, say: age > FIVE ? `${may ?? `${fresh} runs in both lines`}, and the doors do not follow. OpenRiti may be silent` : undefined }
      const words = may ? `${may}. A mended version can start now` : returns(state) && !facts.mainReady ? `every call is with ${fresh} again, and ${DOWN}` : `${fresh} is Latest`
      return (hurry ? undefined : emptying(state, facts, may ? undefined : `${fresh} runs in both lines. The second one goes a minute after its last call`)) ?? go(state, facts, 'latest', { main: state.next, next: null, mainHasNext: false, workers: 'old', healthy: remember(state.healthy, state.next!), ended: ending(state) }, words)
    }

    // There were no figures. The old version has every call until they are back.
    case 'silent':
      if (!facts.figures) return { state }
      return facts.nextReady ? go(state, facts, 'ten', { share: 10 }, `the figures are back, so ${fresh} starts again with 10 of 100 calls`)
        : go(state, facts, 'starting', {}, `the figures are back, and ${fresh} is not up, so it starts again`)      // from there it goes back when it does not come up
    // The old version has its calls again as soon as the doors follow. Where the main line had the new one already, the old one has to come up there first.
    // When it does not for ten minutes, or falls after that, this release ends all the same. Otherwise no mended version could start.
    case 'back': {
      const late = age > FIVE, has = state.mainMayHave, may = `${facts.engine ? `${old} does not come up again` : `OpenRiti says nothing about ${old}`}, so ${has} may still answer`
      if (!facts.shared) return { state, say: late ? `every call should be with ${old}, and the doors do not follow` : undefined }
      if (state.ill && has && age < TEN && !hurry) return { state, say: late ? may : undefined }
      // The last words say why every call went back, and people read them long after. So there are new ones only when these are gone already.
      const words = has ? `${may}. A mended version can start now` : `every call is with ${old} again${facts.mainReady || !facts.engine ? '' : `, and ${DOWN}`}`
      const still = !facts.mainReady && (late || state.falls > 0)          // down for longer than a start takes
      return (hurry ? undefined : emptying(state, facts, late ? words : undefined, { falls: still ? 1 : 0 })) ?? go(state, facts, 'latest', { next: null, ...(still ? { ill: state.since } : {}) })
    }

    // Somebody goes back after a release had ended. The calls move first, then the main line follows.
    case 'returning': {
      // A worker holds nobody up for longer than a start takes, here too.
      const look = facts.nextAnswers && (hurry || age > FIVE) ? 'up' : standing(state, facts, facts.nextReady, TEN)
      if (look === 'lost') return go(state, facts, 'latest', { next: null, workers: 'old', went: null, healthy: remember(state.healthy, state.main!) }, `${fresh} does not start, so every call stays with ${old}`)
      return look === 'up' ? go(state, facts, 'returned', { share: 100 }, `every call goes to ${fresh}`) : look
    }
    case 'returned':
      if (!facts.shared) return { state, say: age > FIVE ? `every call should be with ${fresh}, and the doors do not follow` : undefined }
      return emptying(state, facts) ?? go(state, facts, 'settling', { mainHasNext: true })      // the first line has lost its calls, and what runs there goes a minute later
    default:
      throw new Error(`nobody knows the step "${state.step}"`)
  }
}

const DOWN = 'its programs do not stay up'
const ASKED = 'a person asked for it'
const BLIND = 'Prometheus gives no answer, so nobody can see how the new version does. After five minutes of that every call goes back'

/** The new version has calls. When it does worse, when it falls, or when nobody can see how it does, the old one gets them back. */
function watched(state: State, facts: Facts, up: boolean, patience: number): 'up' | Turn {
  if (!facts.figures && !urgent(state.next!)) return go(state, facts, 'silent', { share: 0, workers: 'one', mainHasNext: false, mainMayHave: mayHave(state, state.next!) }, `no figures for five minutes, so every call goes to ${state.main!.version}`)
  const bad = facts.calls && passed(facts.now, state.since) >= LATE ? worse(facts.calls, state) : null
  if (bad) return back(state, facts, bad)
  const look = standing(state, facts, up, patience)
  return look === 'lost' ? back(state, facts, DOWN) : look
}

/** Is everything up, without a break? Lost: it fell three times, or one fall lasts too long. Otherwise: the state to wait in. */
function standing(state: State, facts: Facts, up: boolean, patience: number): 'up' | 'lost' | Turn {
  const now = facts.now.toISOString()
  if (up) return state.ill ? { state: { ...state, ill: '', mute: false, since: now } } : 'up'
  // Nobody can say how it is. Everything stays where it is, and the patience starts when OpenRiti answers again.
  if (!facts.engine) {
    const say = state.ill && passed(facts.now, state.ill) > FIVE ? 'OpenRiti says nothing about this app, or cannot write into its cluster. The shares stay as they are' : undefined
    return { state: state.mute ? state : { ...state, mute: true, ill: state.ill || now }, say }
  }
  if (state.mute) return { state: { ...state, mute: false, ill: now } }
  if (state.ill) return passed(facts.now, state.ill) < patience ? { state } : 'lost'
  return state.falls >= 2 && patience < Infinity ? 'lost' : { state: { ...state, ill: now, falls: state.falls + 1 } }
}

/**
 * A line has lost its calls, and what runs there goes a minute later. Until then its unused connections close: after half a minute, as `inside` in platform-archetypes/types says.
 * When its programs go first, the proxy beside them keeps those connections, and asks the callers for an hour whether they are still there. Each answer goes to an address
 * that is gone, and that rings like an app that tries closed doors.
 */
function emptying(state: State, facts: Facts, say?: string, more: Partial<State> = {}): Turn | undefined {
  if (state.ill) return { state: { ...state, ill: '', mute: false, since: facts.now.toISOString(), ...more }, say }      // the doors followed since this look, so the minute begins here
  return passed(facts.now, state.since) < MINUTE ? { state } : undefined
}

/** Between two releases nothing waits. `ill` still says since when something is down, so that Pave can show it. */
function resting(state: State, facts: Facts): State {
  return !facts.engine || facts.mainReady === (state.ill === '') ? state : { ...state, ill: facts.mainReady ? '' : facts.now.toISOString() }
}

/** Every call goes back to the good version. Which others may the first line still run then? The one that people leave, once it was told to run there, and those that it never let go before. */
function mayHave(state: State, left: Release): string {
  if (left === state.next && !state.mainHasNext) return state.mainMayHave
  const name = sameVersion(left, goodOne(state)!) ? `${left.version} as the platform changed it` : left.version
  return [...new Set([...state.mainMayHave.split(' or '), name])].filter(Boolean).join(' or ')
}

/**
 * Whose copies end now: what this version had in the second line. When every call goes back, also a worker that only this version has. A page that only this version has runs on (tasks.md, 6.6).
 * When a release ends, also what only the version before it has. After a way back nothing else names that any more, and its line would stay for good.
 */
function ending(state: State, back = false): Release {
  const main = state.main!.parts, next = state.next!.parts
  const own = Object.entries(next).filter(([name, { kind }]) => linesOf(state, name).changes || (back && kind === 'worker' && !main[name]))
  return { ...state.next!, parts: Object.fromEntries([...own, ...Object.entries(main).filter(([name]) => !back && !next[name])]) }
}

/** Every call goes to the old version at once, and this release does not start again by itself. From there nobody goes back further: the tables are those of the new version already, and only the version right before it has to work with them. */
function back(state: State, facts: Facts, why: string, by = ''): Turn {
  const next = state.next!, went = { from: next.version, to: state.main!.version, by, why, at: facts.now.toISOString() }
  return go(state, facts, 'back', { share: 0, mainHasNext: false, mainMayHave: mayHave(state, next), workers: 'old', refused: [...state.refused, next.id].slice(-20), left: next.version, went, healthy: [state.main!], ended: ending(state, true) }, whyBack(went))
}
/** The same words here and in the record of the release. */
export const whyBack = ({ from, to, why }: Went): string => `every call goes back to ${to}, because ${why} (${from})`

/**
 * Worse is what `design.md` says: at least 3 failed calls and more than twice the old version's share of them, or at least 10 answers and more than 1 in 10 later than the goal, and one and a half times as slow as the old version.
 * 6 of 150 against 2 of 1,350 is worse, and so are 9 of 1,000 against none. One failed call is not. Nor are 4 late answers of 60, when a bank is late for 2 of 100 calls of both versions.
 * The last five minutes count by themselves too. Otherwise half an hour of good calls would hide a version that begins to fail at its end.
 */
export function worse(calls: Calls, before: Pick<State, 'was' | 'wasSlow'>): string | null {
  for (const [name, { lately, goal, ...whole }] of Object.entries(calls)) for (const { old, fresh } of lately ? [whole, lately] : [whole]) {
    const now = fresh.all > 0 ? (100 * fresh.bad) / fresh.all : 0, share = old.all > 0 ? (100 * old.bad) / old.all : before.was[name] ?? 0
    if (fresh.bad >= 3 && now > 2 * share) return `${name} failed ${Math.round(fresh.bad)} of ${Math.round(fresh.all)} calls${old.all > 0 ? `, and the old one ${Math.round(old.bad)} of ${Math.round(old.all)}` : `, and the old one ${share.toFixed(1)} of 100 before`}`
    // An old version without calls has no time of its own any more, so its time from the step before counts.
    const time = old.all > 0 ? old.slow : before.wasSlow[name]
    if (fresh.late >= 10 && fresh.late > fresh.all / 10 && time !== undefined && fresh.slow > 1.5 * time) return `${name} needs ${fresh.slow.toFixed(2)} seconds for an answer, promised ${goal}, and the old one needed ${time.toFixed(2)}`
  }
  return null
}

/** The components that answer calls, and that are not the same in both versions. */
export function changing(state: State): string[] {
  return Object.keys(state.next?.parts ?? {}).filter(name => {
    const { kind, changes } = linesOf(state, name)
    return changes && ['answers', 'custom'].includes(kind) && !state.paused.includes(name)
  })
}

/** Development, staging and previews: the new version replaces the old one. In the first two, each job runs twice. */
export function elsewhere(state: State, wish: Release, facts: Facts, rehearse = true): Turn {
  if (state.step === 'retired') return { state }
  // What does not run proves nothing. So its healthy time starts again when nothing is paused any more.
  const still = Object.keys(wish.parts).filter(name => state.paused.includes('*') || state.paused.includes(name)).join(', ')
  if (still && state.step === 'healthy') return go(state, facts, 'checking', {}, `${still} is paused, so ${wish.version} does not count as healthy`)
  if (state.paused.includes('*')) return { state }
  if (state.main?.id !== wish.id) return go(state, facts, 'checking', { main: wish, open: true, runs: {} }, `${wish.version} starts`)
  if (state.step === 'unhealthy') return { state }
  if (state.step === 'healthy') {
    // New doors or copies look like a fall for some seconds. The healthy time goes on meanwhile, and also while OpenRiti can't say how it is. But then the state says so.
    const now = facts.now.toISOString()
    if (facts.mainReady) return { state: state.ill || state.mute ? { ...state, ill: '', mute: false } : state }
    if (!facts.engine) return { state: state.mute ? state : { ...state, mute: true, ill: state.ill || now } }
    if (!state.ill || state.mute) return { state: { ...state, mute: false, ill: now } }
    return passed(facts.now, state.ill) < 60 ? { state } : go(state, facts, 'checking', {}, `${wish.version} is not healthy`)
  }
  if (!facts.mainReady) {
    // A run asked for by hand or by Pave takes the place of the job's own clock, and putting that back takes the cluster about a minute.
    const ran = Object.entries(state.runs).filter(([, run]) => run.number === 2 && run.once === '').map(([name]) => name).join(', ')
    return { state, say: ran && Object.values(state.runs).every(run => run.once === '') ? `${ran} ran twice, and both runs ended well. Its own clock comes back now` : undefined }
  }
  const runs = { ...state.runs }
  for (const [name, part] of Object.entries(wish.parts)) {
    if (part.kind !== 'job' || !rehearse || state.paused.includes(name)) continue
    const run = runs[name], end = facts.runs[name]
    if (!run) runs[name] = { ...soon(facts.now), number: 1 }
    else if (run.once !== '' && end === 'bad') return go(state, facts, 'unhealthy', { runs: { ...runs, [name]: { ...run, once: '' } } }, `${name}: run ${run.number} of ${wish.version} did not end well`)
    else if (run.once !== '' && end === 'good') runs[name] = run.number === 1 ? { ...soon(facts.now), number: 2 } : { ...run, once: '' }
  }
  if (JSON.stringify(runs) !== JSON.stringify(state.runs)) return { state: { ...state, runs } }
  if (still || Object.values(runs).some(run => run.once !== '')) return { state }
  return go(state, facts, 'healthy', { healthy: [wish] }, `${wish.version} is healthy`)
}

/** What one person asked for. It is done at once, once. */
export function ask(state: State, what: Ask, facts: Facts): Turn {
  const done = (more: Partial<State>, say: string): Turn => ({ state: { ...state, asked: what.id, ...more }, say: `${say} (${what.by})` })
  const thing = what.part ?? 'the app', part = what.part ?? '*'
  if (!ORDERS.includes(what.do)) return done({}, `nobody understands the order "${what.do}", so nothing changes`)
  if (what.do === 'pause') return done({ paused: [...new Set([...state.paused, part])] }, `${thing} is paused`)
  if (what.do === 'resume') {
    const line = state.lines.some(one => part === '*' || one === '*' || one === part)
    return done({ paused: part === '*' ? [] : state.paused.filter(p => p !== part), since: facts.now.toISOString(), ill: facts.now.toISOString() }, line ? `${thing} goes on once its line "paused" has left Git` : `${thing} goes on`)
  }
  if (what.do === 'run' && (state.main?.parts[part]?.kind !== 'job' || state.paused.some(one => one === '*' || one === part))) return done({}, `${thing} does not start: it is paused, or it is no job`)
  if (what.do === 'run') return done({ runs: { ...state.runs, [part]: { ...soon(facts.now), number: 0 } } }, `${part} starts by hand`)
  if (what.do === 'go-on') return done({ goOn: true }, 'the release goes on with few calls')
  if (what.do === 'retire') return done({ step: 'retired', paused: ['*'], open: false }, 'the app is closed and stopped, and its data is kept')
  // Also while the first line takes the new version over: the old one is still there, or comes back within a minute.
  if (canEnd(state)) {
    const turn = back(state, facts, ASKED, what.by)
    return { ...turn, state: { ...turn.state, asked: what.id } }
  }
  if (state.step === 'back') return done({}, `every call goes back to ${state.main!.version} already`)
  if (returns(state)) return done({}, `it goes back to ${state.next!.version} already`)
  const good = former(state)
  if (!good || state.step !== 'latest') return done({}, 'there is no earlier healthy version to go back to right now')
  // "gone-back": somebody already moved the calls in the cell itself, so nothing has to start and no call moves twice.
  const moved = what.do === 'gone-back'
  const turn = go(state, facts, moved ? 'returned' : 'returning', {
    next: good, share: moved ? 100 : 0, mainHasNext: false, workers: 'new', left: state.main!.version, went: { from: state.main!.version, to: good.version, by: what.by, why: ASKED, at: facts.now.toISOString() }, healthy: [good], refused: [...state.refused, state.main!.id].slice(-20), asked: what.id
  })
  const which = sameVersion(good, state.main!) ? `${good.version} as it ran before the platform changed something` : good.version
  return { ...turn, say: `${moved ? `every call went to ${which} by hand` : `${which} starts beside ${state.main!.version}, then every call goes to it`} (${what.by})` }
}

/** Two minutes from now, as five fields of cron in UTC. */
export function soon(now: Date): { once: string; asked: string } {
  const t = new Date(now.getTime() + 120_000)
  return { once: `${t.getUTCMinutes()} ${t.getUTCHours()} ${t.getUTCDate()} ${t.getUTCMonth() + 1} *`, asked: now.toISOString() }
}
