// Both halves of an order joined: what a person types at the API, and what the real release controller does with it.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { parse } from 'yaml'
import { OWNERS, type State } from '../../cells/cells.ts'
import { ask, production, type Facts } from '../../releases/releases.ts'
import { factsOf } from '../../releases/test/facts-of.ts'
import { afterTheKey } from '../by-key.ts'
import { cellOf, cellText, readApp } from '../cell.ts'
import { nameOf } from '../maps.ts'
import { VERSIONS, appFile } from './company.ts'
import { world } from './world.ts'

const good = { all: 1350, bad: 2, slow: 0.1, late: 0 }, fine = { all: 250, bad: 0, slow: 0.1, late: 0 }, worse = { all: 150, bad: 6, slow: 0.1, late: 0 }
const cell = (version: string, digit: number, record = 'R-900') => cellText(cellOf({ app: readApp(appFile()), environment: 'production', version, image: `sha256:${String(digit).repeat(64)}`, record, versions: parse(VERSIONS)['v1.3.0'] }))

/** refunds in production: all but the last of these versions came out well, and the last one is on its way. */
async function scene(t: TestContext, ...versions: string[]) {
  const w = await world(t), name = nameOf('refunds', 'production')
  w.github.commit('company-org', { 'repositories.yaml': `${w.github.file('company-org', 'repositories.yaml')}product-api-refunds: checkout\n` })
  w.github.addRepo('product-api-refunds', { 'app.yaml': appFile() })
  let now = Date.now()
  const data = () => Object.fromEntries(Object.entries(w.kube.maps.get(name)!.data).map(([key, value]) => [key, JSON.parse(value)])) as any
  /** One look of the release controller. */
  const look = (seconds = 10, facts: Partial<Facts> = {}): State => {
    const { wish, state, ask: order } = data(), all = factsOf(state, new Date(now += seconds * 1000), { calls: { api: { old: good, fresh: fine, goal: 0.5 } }, ...facts })
    const turn = order && order.id !== state.asked ? ask(state, order, all) : production(state, wish.release, all)
    w.kube.state('refunds', 'production', turn.state, turn.say)
    return turn.state
  }
  const until = (step: string) => { for (let i = 0; i < 5000; i++) if (look().step === step) return; throw new Error(`never ${step}`) }
  const [first, ...later] = versions
  w.github.commit('platform-deployments', { 'apps/refunds/production.yaml': cell(first!, 1) }); w.deploy(); w.kube.healthy('refunds', 'production')
  later.forEach((version, n) => { w.github.commit('platform-deployments', { 'apps/refunds/production.yaml': cell(version, n + 2) }); w.deploy(); until('starting'); if (n < later.length - 1) until('latest') })
  const program = await w.start(), call = async (who: string, what: string, body: object = {}) => { const { status, body: said } = await w.call(program, who, 'POST', `/v1/apps/refunds/${what}`, { reason: 'INC-209', ...body }); return { status, ...said } }
  return { w, program, call, look, until, data, back: (who: string) => call(who, 'rollback'), state: () => data().state as State }
}
const already = (words: string) => (said: any) => { assert.equal(said.status, 409); assert.equal(said.message, words); return true }

test('v1.2.0 goes back by itself, and Chloe, who was called, types the way back as well: v1.1.0 stays, and nobody lands at v1.0.0', async t => {
  const { back, look, until, state } = await scene(t, 'v1.0.0', 'v1.1.0', 'v1.2.0')
  until('ten')
  look(130, { calls: { api: { old: good, fresh: worse, goal: 0.5 } } })
  assert.equal(state().step, 'back')
  assert.match((await back('chloe-dubois')).message, /^refunds goes back to v1\.1\.0 already/)
  until('latest')
  const said = await back('chloe-dubois')
  assert.deepEqual([said.status, state().main!.version, state().healthy.map(one => one.version)], [422, 'v1.1.0', ['v1.1.0']], 'no record of ours brought it back here, so there is only nothing older')
})

test('Chloe goes back, and a minute later Yuki types the same: they read who did it, and every call stays where it is well', async t => {
  const { back, look, until, state } = await scene(t, 'v1.0.0', 'v1.1.0', 'v1.2.0')
  until('ten')
  const one = await back('chloe-dubois')
  assert.deepEqual([one.status, one.from, one.to], [202, 'v1.2.0', 'v1.1.0'])
  look(5)
  already(`refunds goes back to v1.1.0 already: ${one.record}. Is v1.1.0 ill too? There is no older version to go to, so stop the app then.`)(await back('yuki-tanaka'))
  until('latest')
  const two = await back('yuki-tanaka')
  already(`refunds is back at v1.1.0 already: ${one.record}. Is v1.1.0 ill too? There is no older version to go to, so stop the app then.`)(two)
  assert.deepEqual([two.record, two.fix, state().main!.version], [one.record, 'pave app pause refunds', 'v1.1.0'])
})

for (const step of ['settling', 'moving']) test(`At the end of a release, in the step ${step}, one person goes back, to the version right before it`, async t => {
  const { back, look, until, state } = await scene(t, 'v1.0.0', 'v1.1.0', 'v1.2.0')
  until(step)
  const said = await back('chloe-dubois')
  assert.deepEqual([said.status, said.from, said.to], [202, 'v1.2.0', 'v1.1.0'])
  assert.deepEqual([look(5).step, state().main!.version], ['back', 'v1.1.0'], 'and the release controller does exactly that')
})

test('The record says that the calls went back when they did: not when it was only asked for, and not while both lines still run the new version', async t => {
  for (const step of ['ten', 'moving']) {
    const { program, back, look, until, data, state } = await scene(t, 'v1.0.0', 'v1.1.0')
    until(step)
    const { version, image } = state().main!, { record } = await back('chloe-dubois'), row = (await program.pave.records.row(record))!, order = { id: `${record}-1` }
    const went = async () => 'done' in await program.pave.steps.handlers['calls-back']!({ record, row, n: 2, name: 'calls-back', input: { from: 'v1.1.0', to: { version, image } }, tries: 0, results: { order }, kept: undefined, say: () => {} })
    assert.deepEqual([data().ask.id, state().step, await went()], [order.id, step, false], 'the release controller has not read the order')
    look(5, step === 'ten' ? { shared: false } : { mainReady: false }); look(5, step === 'ten' ? { shared: false } : { mainReady: false })
    assert.deepEqual([state().step, state().main!.version, await went()], ['back', 'v1.0.0', false], step === 'ten' ? 'the doors do not follow yet' : 'the first line still runs v1.1.0')
    look(5)
    assert.equal(await went(), true)
  }
})

/** What the step "calls-back" of this record says at one look. `minutes`: for how long it has waited already. */
async function looks({ program, state }: Awaited<ReturnType<typeof scene>>, record: string, minutes = 0): Promise<{ done: boolean; waits?: string; says?: string }> {
  const { version, image } = state().healthy[0]!, row = (await program.pave.records.row(record))!, said: any[] = []
  const turn: any = await program.pave.steps.handlers['calls-back']!({ record, row, n: 2, name: 'calls-back', input: { from: 'v1.1.0', to: { version, image } }, tries: 0, results: { order: { id: `${record}-1` } }, kept: minutes ? { since: Date.now() - minutes * 60_000 } : undefined, say: (_who, _what, data) => { said.push(data) } })
  return { done: 'done' in turn, ...('for' in turn ? { waits: turn.for } : {}), ...(said[0]?.text ? { says: said[0].text } : {}) }
}

test('In the middle of a release a program of the old version is down: the record says at once that the calls are back, because that program never had to change', async t => {
  for (const step of ['ten', 'all']) {
    const s = await scene(t, 'v1.0.0', 'v1.1.0')
    s.until(step)
    const { record } = await s.back('chloe-dubois')
    s.look(5, { mainReady: false }); s.look(5, { mainReady: false })
    assert.deepEqual([s.state().step, await looks(s, record)], ['back', { done: true }], step)
  }
})

test('At the end of a release the old version does not come up again: the record says so after ten minutes, and goes on, so that a mended version can start', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0')
  s.until('moving')
  const { record } = await s.back('chloe-dubois'), down = (seconds: number) => s.look(seconds, { mainReady: false })
  down(5); down(500)
  assert.deepEqual(await looks(s, record), { done: false, waits: 'the calls to move' })
  down(110)
  const says = 'v1.0.0 is not up again yet, so v1.1.0 may still answer. A mended version can start now'
  assert.deepEqual(await looks(s, record), { done: true, says })
  await s.w.until('Pave puts Git right', async () => (await s.program.pave.records.row(record))!.state === 'done', () => { s.w.approve() })
  assert.equal(parse(s.w.github.file('platform-deployments', 'apps/refunds/production.yaml')!).version, 'v1.0.0')
  assert.ok((await s.program.pave.records.entries(record)).some(entry => entry.what === 'calls-went-back' && entry.data.says === says), 'and the record has exactly these words')
})

test('The doors follow only after 17 minutes: the record stays open as long as the release controller works on it, or nobody would put Git right', async t => {
  for (const step of ['ten', 'latest']) {
    const s = await scene(t, 'v1.0.0', 'v1.1.0')
    s.until(step)
    const { record } = await s.back('chloe-dubois')
    s.look(5, { nextReady: false }); s.look(5, { shared: false, nextReady: step === 'ten' })
    assert.deepEqual(await looks(s, record, 16), { done: false, waits: 'the calls to move, for more than 15 minutes now. The way by hand stands in platform-clusters/by-hand' }, step)
    s.look(5); s.look(5); s.look(5)
    assert.deepEqual([(await looks(s, record, 17)).done, s.state().step], [true, step === 'ten' ? 'back' : 'returned'])
  }
})

test('Going back has failed, or nobody has read the order: then the record does end after a quarter of an hour', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0')
  s.until('ten')
  const { record } = await s.back('chloe-dubois')
  assert.deepEqual(await looks(s, record, 14), { done: false, waits: 'the calls to move' }, 'the release controller is off')
  await assert.rejects(looks(s, record, 16), /The calls did not go back in 15 minutes/)
  // A later order lies there, and went over the first one before anybody read it. The release still goes on, so nothing went back.
  await s.program.pave.maps.order('refunds', 'production', { id: 'R-9999-1', do: 'pause', by: 'leila-haddad', part: 'api' }); s.look(5)
  assert.deepEqual([s.state().step, s.state().asked, await looks(s, record)], ['ten', 'R-9999-1', { done: false, waits: 'the calls to move' }])
})

test('Whole app stopped while it goes back: the record says that the calls are back, and Git names the good version, so nothing brings the ill one again later', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0')
  s.until('moving')
  const { record } = await s.back('chloe-dubois')
  s.look(5, { mainReady: false, shared: false })
  await s.w.until('the order is heard', async () => s.state().asked === `${record}-1`)
  assert.equal((await s.call('chloe-dubois', 'pause')).status, 202)
  await s.w.until('the second one is given', () => s.data().ask.do === 'pause'); s.look(5)
  await s.w.until('Pave puts Git right', async () => (await s.program.pave.records.row(record))!.state === 'done', () => { s.w.approve() })
  const git = parse(s.w.github.file('platform-deployments', 'apps/refunds/production.yaml')!)
  assert.equal(git.version, 'v1.0.0')
})

const inGit = ({ w }: Awaited<ReturnType<typeof scene>>): string => parse(w.github.file('platform-deployments', 'apps/refunds/production.yaml')!).version
/** The record of a release, as far as the release controller is concerned: its step "calls". */
const releaseOf = async ({ program: { pave } }: Awaited<ReturnType<typeof scene>>, version: string, digit: number): Promise<string> => {
  const input = { version, image: `sha256:${String(digit).repeat(64)}` }
  return (await pave.records.begin({ ask: 'release', app: 'refunds', team: 'checkout', person: 'leila-haddad', what: input, caller: 'leila-haddad', key: version, steps: [{ name: 'calls', input }] })).record
}

test('Pave had read Git a moment before it put it right: the record still says that Git names the good version too', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), { pave } = s.program;
  (pave.ours as { fresh: number }).fresh = 15_000                                                // as it really runs. The other tests read everything anew
  s.until('ten')
  const { record } = await s.back('chloe-dubois')
  s.look(5); s.look(5)
  await s.w.until('the way back is written down', async () => (await pave.records.row(record))!.state === 'done', () => { s.w.approve() })
  assert.deepEqual([inGit(s), (await pave.records.entries(record)).find(entry => entry.what === 'git-names-it')?.data.says], ['v1.0.0', 'Git names it too'])
})

/** The records that follow from the emergency key, when Pave looks once more. */
async function afterwards(s: Awaited<ReturnType<typeof scene>>): Promise<string[]> {
  await afterTheKey(s.program.pave, await s.program.pave.maps.all())
  return (await s.program.pave.records.sql<{ ask: string; person: string }[]>`select ask, person from records where reason = 'The emergency key was used' order by asked_at, record`).map(one => `${one.ask} by ${one.person}`)
}

test('A mended version comes in while somebody still goes back: Pave takes only the version out of Git that people left, and the mended one starts when that has ended', async t => {
  for (const [from, at] of [['ten', 'back'], ['latest', 'returning'], ['latest', 'settling']] as const) {
    const s = await scene(t, 'v1.0.0', 'v1.1.0'), { pave } = s.program
    s.until(from)
    const { record } = await s.back('chloe-dubois')
    if (s.look(5).step !== at) s.until(at)
    assert.equal(inGit(s), 'v1.1.0', at)
    // The yes for v1.2.0 came a minute ago, and now it is merged.
    s.w.github.commit('platform-deployments', { 'apps/refunds/production.yaml': cell('v1.2.0', 3, 'R-901') })
    const next = await releaseOf(s, 'v1.2.0', 3)
    void pave.steps.go(next)
    await s.w.until(`${at}: the way back is written down`, async () => (await pave.records.row(record))!.state === 'done', () => { s.w.approve(); s.w.deploy(); s.look(5) })
    s.until('ten'); await pave.steps.go(next, true)
    assert.deepEqual([inGit(s), s.state().next!.version, s.state().main!.version, (await pave.records.row(next))!.state], ['v1.2.0', 'v1.2.0', 'v1.0.0', 'open'], at)
    assert.ok((await pave.records.entries(record)).some(entry => entry.data.says === 'Git names v1.2.0 already, and that one stays'), at)
  }
})

test('A version went back by itself while the API was off: its record says why and since when, and not when the last step ended', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), { pave } = s.program
  s.until('ten'); s.look(130, { calls: { api: { old: good, fresh: worse, goal: 0.5 } } })
  const { says } = s.data(), went = s.state().went!
  s.until('latest')
  const record = await releaseOf(s, 'v1.1.0', 2)
  void pave.steps.go(record)
  await s.w.until('it ends', async () => (await pave.records.row(record))!.state === 'gone-back', () => { s.w.approve() })
  const last = (await pave.records.entries(record)).at(-1)!
  assert.deepEqual([last.data.text, last.data.since, last.data.to, inGit(s)], [says.text, went.at, 'v1.0.0', 'v1.0.0'])
  assert.match(says.text, /because api failed 6 of 150 calls/)
})

test('v1.1.0 goes back by itself at the end of its release, and v1.0.0 does not come up again: the record of the release says who may still answer, as every page does', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), { pave } = s.program
  s.until('settling'); s.look(60, { mainReady: false, calls: { api: { old: good, fresh: worse, goal: 0.5 } } })
  const record = await releaseOf(s, 'v1.1.0', 2)
  void pave.steps.go(record)
  await s.w.until('it ends', async () => (await pave.records.row(record))!.state === 'gone-back', () => { s.w.approve(); s.look(5, { mainReady: false }) })
  assert.match((await pave.records.entries(record)).at(-1)!.data.text, /^every call goes back to v1\.0\.0, because api failed 6 of 150 calls.* \(v1\.1\.0\)\. v1\.0\.0 is not up again yet, so v1\.1\.0 may still answer$/)
})

test('A version went back by itself while the API was off, and somebody puts Git right just before Pave does: its record still ends, with the reason and on the page', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), { pave } = s.program, pulls = () => s.w.github.repo('platform-deployments').pulls.filter(pull => /^Go back/.test(pull.title))
  s.until('ten'); s.look(130, { calls: { api: { old: good, fresh: worse, goal: 0.5 } } }); s.until('latest')
  const record = await releaseOf(s, 'v1.1.0', 2)
  void pave.steps.go(record)
  await s.w.until('Pave has asked for it', () => pulls().length === 1)
  s.w.github.commit('platform-deployments', { 'apps/refunds/production.yaml': cell('v1.0.0', 1, 'none') }); s.w.deploy(); s.look(5)
  assert.deepEqual([s.state().step, s.state().left], ['latest', ''])
  await s.w.until('it ends', async () => (await pave.records.row(record))!.state !== 'open')
  assert.deepEqual([(await pave.records.row(record))!.state, inGit(s)], ['gone-back', 'v1.0.0'])
  assert.match((await pave.records.entries(record)).at(-1)!.data.text, /because api failed 6 of 150 calls/)
  assert.deepEqual(pulls().map(pull => pull.state), ['closed'], 'and no request of Pave stays open')
})

test('The API was off when v1.1.0 became Latest, and also when somebody went back: the record of its release tells no step of the other version as its own', async t => {
  for (const step of ['returned', 'settling', 'moving']) {
    const s = await scene(t, 'v1.0.0', 'v1.1.0'), { pave } = s.program
    s.until('latest')
    const gone = ask({ ...s.state(), uses: [{ do: 'back', who: 'chloe-dubois', at: new Date(Date.now()).toISOString() }] }, { id: '', do: 'gone-back', by: 'chloe-dubois' }, { now: new Date(Date.now()) } as Facts)
    s.w.kube.state('refunds', 'production', gone.state, gone.say)
    if (step !== 'returned') s.until(step)
    const record = await releaseOf(s, 'v1.1.0', 2)
    await pave.records.sql`update records set asked_at = now() - interval '3 hours' where record = ${record}`
    await pave.steps.go(record, true)
    assert.deepEqual((await pave.records.entries(record)).filter(entry => entry.what === 'calls').map(entry => entry.data.says), [], step)
    // Pave writes down what the emergency key did, and this record ends with it, long before that step has ended.
    assert.deepEqual(await afterwards(s), ['rollback by chloe-dubois'], step); void pave.steps.go(record)
    await s.w.until(`${step}: it ends`, async () => (await pave.records.row(record))!.state !== 'open')
    assert.deepEqual([(await pave.records.row(record))!.state, (await pave.records.entries(record)).at(-1)!.data.to, s.state().step], ['gone-back', 'v1.0.0', step])
  }
})

test('The emergency key went back, and then two owners brought in v1.2.0 by hand: Pave leaves theirs in Git', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0')
  s.until('latest')
  const use = { do: 'back' as const, who: 'chloe-dubois', at: new Date(Date.now()).toISOString() }
  const gone = ask({ ...s.state(), uses: [use] }, { id: '', do: 'gone-back', by: 'chloe-dubois' }, { now: new Date() } as Facts)
  s.w.kube.state('refunds', 'production', gone.state, gone.say)
  s.w.github.commit('platform-deployments', { 'apps/refunds/production.yaml': cell('v1.2.0', 3, 'none') }); s.w.deploy()
  assert.deepEqual(await afterwards(s), [])
  // The same with the version that people left: that one does go out of Git, whoever had brought it in.
  s.w.github.commit('platform-deployments', { 'apps/refunds/production.yaml': cell('v1.1.0', 2, 'none') }); s.w.deploy()
  s.w.kube.state('refunds', 'production', state => ({ refused: [...state.refused, s.data().wish.release.id] }))
  assert.deepEqual(await afterwards(s), ['rollback by chloe-dubois'])
})

test('A version went back by itself, and then Chloe stopped the app with the emergency key: the record says that she stopped it, and not that she went back', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0')
  s.until('ten')
  s.look(130, { calls: { api: { old: good, fresh: worse, goal: 0.5 } } }); s.look(5); s.look(70)
  assert.deepEqual([s.state().step, s.state().left], ['latest', 'v1.1.0'])
  const stop = { do: 'stop' as const, who: 'chloe-dubois', at: new Date(Date.now()).toISOString() }
  s.w.kube.state('refunds', 'production', { paused: ['*'], uses: [stop] }, 'the app is paused (chloe-dubois)')
  assert.deepEqual(await afterwards(s), ['pause by chloe-dubois'])
  assert.deepEqual(await afterwards(s), ['pause by chloe-dubois'], 'one record for one use')
  // With the key she did both, so both stand there.
  s.w.kube.state('refunds', 'production', { uses: [{ ...stop, do: 'back', at: new Date(Date.now() + 1000).toISOString() }, stop] })
  assert.deepEqual((await afterwards(s)).toSorted(), ['pause by chloe-dubois', 'rollback by chloe-dubois'])
})

test('Pave was off when Chloe went back with the emergency key, and comes back while the first line still changes: it never writes the ill version into Git', async t => {
  const { w, program, until, data, state } = await scene(t, 'v1.0.0', 'v1.1.0')
  until('latest')
  const records = async () => (await program.pave.records.sql`select record from records where ask = 'rollback'`).length, at = new Date().toISOString()
  // Somebody put Git right by hand before Pave was back.
  w.github.commit('platform-deployments', { 'apps/refunds/production.yaml': cell('v1.0.0', 1) }); w.deploy()
  let now = Date.now() + 9_000_000
  const facts = (): Facts => factsOf(state(), new Date(now += 10_000))
  let one = ask({ ...state(), uses: [{ do: 'back', who: 'chloe-dubois', at }] }, { id: '', do: 'gone-back', by: 'chloe-dubois' }, facts()).state
  for (const step of ['returned', 'settling', 'moving', 'latest']) {
    while (one.step !== step) one = production(one, data().wish.release, facts()).state
    w.kube.state('refunds', 'production', one, 'every call went to v1.0.0 by hand (chloe-dubois)')
    await afterTheKey(program.pave, await program.pave.maps.all())
    assert.deepEqual([step, await records()], [step, 0])
  }
})

/** How the record of a release ended: its state, its last words, what else stands in that line, and whether the team was told. */
async function endOf({ program: { pave }, w }: Awaited<ReturnType<typeof scene>>, record: string) {
  void pave.steps.go(record)
  await w.until(`${record} ends`, async () => (await pave.records.row(record))!.state !== 'open', () => { w.approve(); w.deploy() })
  const entries = await pave.records.entries(record), { text, says, since, ...more } = entries.at(-1)!.data
  return { state: (await pave.records.row(record))!.state, says: text ?? says, more, told: entries.some(entry => ['told', 'not-told'].includes(entry.what)) }
}
const WORSE = { calls: { api: { old: good, fresh: worse, goal: 0.5 } } }

test('v1.1.0 did worse while Pave was off, and the owners put v1.0.0 into Git before Pave is back: the record gives the reason, the team hears it, and nobody reads that the owners did it', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), record = await releaseOf(s, 'v1.1.0', 2)
  s.until('ten'); s.look(130, WORSE); s.until('latest')
  s.w.github.commit('platform-deployments', { 'apps/refunds/production.yaml': cell('v1.0.0', 1, 'none') }); s.w.deploy(); s.look(5)
  assert.equal(s.state().left, '')
  const { state, says, more, told } = await endOf(s, record)
  assert.deepEqual([state, more, told], ['gone-back', { to: 'v1.0.0' }, true])
  assert.match(says, /^every call goes back to v1\.0\.0, because api failed 6 of 150 calls/)
})

test('Two owners bring in v1.1.1 by hand in the middle of a release: the record says so, nobody reads that something went back by itself or by a person, and theirs stays in Git', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), record = await releaseOf(s, 'v1.1.0', 2)
  s.until('ten')
  s.w.github.commit('platform-deployments', { 'apps/refunds/production.yaml': cell('v1.1.1', 7, 'none') }); s.w.deploy(); s.look(5)
  assert.deepEqual([s.state().step, s.state().went!.by], ['back', OWNERS])
  const { state, says, more, told } = await endOf(s, record)
  assert.deepEqual([state, says, more, told, inGit(s)], ['gone-back', 'every call goes back to v1.0.0, because the owners brought in v1.1.1 (v1.1.0)', { to: 'v1.0.0' }, false, 'v1.1.1'])
})

test('Chloe takes v1.1.0 back, and the record of its release ends after hers: the page of the app says who did it, and names her record', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), { pave } = s.program, record = await releaseOf(s, 'v1.1.0', 2)
  s.until('ten')
  const { record: hers } = await s.back('chloe-dubois')
  await s.w.until('hers has ended', async () => (await pave.records.row(hers))!.state === 'done', () => { s.w.approve(); s.w.deploy(); s.look(5) })
  await endOf(s, record); await pave.records.sql`update records set ended_at = ended_at + interval '1 minute' where record = ${record}`
  const { body: { lastChange } } = await s.w.call(s.program, 'leila-haddad', 'GET', '/v1/apps/refunds')
  assert.deepEqual([lastChange.record, lastChange.back.by, lastChange.back.record, lastChange.back.incident], [record, 'Chloe Dubois', hers, 'INC-209'])
})

test('Somebody asked for v1.2.0 before Chloe took v1.1.0 back, and later v1.2.0 does worse too: its record gives its own reason and not hers, and Git names v1.0.0 again', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), { pave } = s.program
  s.until('latest')
  const record = await releaseOf(s, 'v1.2.0', 3), { record: hers } = await s.back('chloe-dubois')
  s.until('latest'); await s.w.until('hers has ended', async () => (await pave.records.row(hers))!.state === 'done', () => { s.w.approve(); s.w.deploy(); s.look(5) })
  // The yes for v1.2.0 comes only now.
  s.w.github.commit('platform-deployments', { 'apps/refunds/production.yaml': cell('v1.2.0', 3, 'R-901') }); s.w.deploy(); s.until('ten')
  await pave.steps.go(record, true); assert.equal((await pave.records.row(record))!.state, 'open')
  s.look(130, WORSE)
  const { state, says, more } = await endOf(s, record)
  assert.deepEqual([state, more, inGit(s)], ['gone-back', { to: 'v1.0.0' }, 'v1.0.0'])
  assert.match(says, /^every call goes back to v1\.0\.0, because api failed 6 of 150 calls.* \(v1\.2\.0\)$/)
})

test('Chloe uses the emergency key in the middle of a release, and Git still names what she left: the record of the release waits for hers, and names it', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), { pave } = s.program, record = await releaseOf(s, 'v1.1.0', 2)
  s.until('ten')
  const gone = ask({ ...s.state(), uses: [{ do: 'back', who: 'chloe-dubois', at: new Date().toISOString() }] }, { id: '', do: 'gone-back', by: 'chloe-dubois' }, { now: new Date() } as Facts)
  s.w.kube.state('refunds', 'production', gone.state, gone.say)
  await pave.steps.go(record, true)
  assert.deepEqual([(await pave.records.row(record))!.state, (await pave.steps.waitsFor(record))!.for], ['open', 'Pave, which writes down what the emergency key did'])
  assert.deepEqual(await afterwards(s), ['rollback by chloe-dubois'])
  const [hers] = await pave.records.sql<{ record: string }[]>`select record from records where ask = 'rollback'`, { state, says, more } = await endOf(s, record)
  assert.deepEqual([state, says, more], ['gone-back', `Chloe Dubois took it back to v1.0.0. Why stands in ${hers!.record}`, { record: hers!.record, to: 'v1.0.0' }])
})

test('Chloe used the emergency key while Pave was off, and Git was put right before Pave is back: the record of the release and the page of versions name her', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), record = await releaseOf(s, 'v1.1.0', 2)
  s.until('ten')
  const gone = ask({ ...s.state(), uses: [{ do: 'back', who: 'chloe-dubois', at: new Date().toISOString() }] }, { id: '', do: 'gone-back', by: 'chloe-dubois' }, { now: new Date() } as Facts)
  s.w.kube.state('refunds', 'production', gone.state, gone.say); s.until('latest')
  s.w.github.commit('platform-deployments', { 'apps/refunds/production.yaml': cell('v1.0.0', 1) }); s.w.deploy(); s.look(5)
  assert.deepEqual(await afterwards(s), [], 'nothing is left to put right')
  assert.deepEqual([(await endOf(s, record)).state, (await s.program.pave.records.entries(record)).at(-1)!.data.says], ['gone-back', 'Chloe Dubois took it back to v1.0.0 with the emergency key'])
  s.w.github.repo('product-api-refunds').releases.push({ id: 1, tag_name: 'v1.1.0', name: 'v1.1.0', body: '', draft: false, prerelease: true, target_commitish: 'main', published_at: new Date().toISOString() })
  const { body: { versions: [one] } } = await s.w.call(s.program, 'leila-haddad', 'GET', '/v1/apps/refunds/releases')
  assert.deepEqual([one.version, one.back.by, one.back.record], ['v1.1.0', 'Chloe Dubois', record])
})

test('v1.1.0 went back by itself, and Chloe uses the emergency key before Git is put right: both records end, Git is changed once, and no request stays open', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), { pave } = s.program, pulls = () => s.w.github.repo('platform-deployments').pulls.filter(pull => /^Go back/.test(pull.title))
  const record = await releaseOf(s, 'v1.1.0', 2)
  s.until('ten'); s.look(130, WORSE); s.look(5)
  void pave.steps.go(record); await s.w.until('Pave has asked for it', () => pulls().length === 1)
  s.w.kube.state('refunds', 'production', { uses: [{ do: 'back', who: 'chloe-dubois', at: new Date().toISOString() }] })
  assert.deepEqual(await afterwards(s), ['rollback by chloe-dubois'])
  await s.w.until('nothing is open', async () => (await pave.records.sql`select 1 from records where state = 'open'`).length === 0, () => { s.w.approve(); s.w.deploy(); s.look(5) })
  assert.deepEqual([inGit(s), pulls().filter(pull => pull.state === 'open').length, pulls().filter(pull => pull.merged).length], ['v1.0.0', 0, 1])
  assert.deepEqual((await pave.records.sql`select ask, state from records where app = 'refunds' order by asked_at`).map(row => `${row.ask} ${row.state}`), ['release gone-back', 'rollback done'])
})

test('Somebody stops the app while the version before still starts: the record waits for whoever lets it go on, and sends nobody to the way by hand', async t => {
  const s = await scene(t, 'v1.0.0', 'v1.1.0'), slow = { nextReady: false }
  s.until('latest')
  const { record } = await s.back('chloe-dubois'); s.look(5, slow)
  assert.equal((await s.call('chloe-dubois', 'pause')).status, 202)
  await s.w.until('that order is given', () => s.data().ask.do === 'pause'); s.look(5, slow)
  assert.deepEqual([s.state().step, s.state().paused, await looks(s, record, 16)], ['returning', ['*'], { done: false, waits: 'somebody to let the app go on' }])
  assert.equal((await s.call('chloe-dubois', 'resume')).status, 202)
  await s.w.until('it may go on', () => s.data().ask.do === 'resume'); s.look(5, slow)
  assert.deepEqual([s.state().step, s.state().paused, await looks(s, record)], ['returning', [], { done: false, waits: 'the calls to move' }])
})

test('While somebody goes back after a release, nobody else is told to stop the app', async t => {
  const { back, look, until, state } = await scene(t, 'v1.0.0', 'v1.1.0')
  until('latest')
  const one = await back('chloe-dubois')
  look(5)
  assert.equal(state().step, 'returning')
  already(`refunds goes back to v1.0.0 already: ${one.record}. Is v1.0.0 ill too? There is no older version to go to, so stop the app then.`)(await back('yuki-tanaka'))
  until('returned'); assert.equal((await back('yuki-tanaka')).status, 409)
  until('latest')
  assert.deepEqual([state().main!.version, (await back('yuki-tanaka')).message.split('. ')[0]], ['v1.0.0', `refunds is back at v1.0.0 already: ${one.record}`])
})

test('Chloe goes back, and in the same second Leila stops a component: both happen, one after the other', async t => {
  const { w, program, back, call, look, data, state } = await scene(t, 'v1.0.0', 'v1.1.0')
  const one = await back('chloe-dubois'), two = await call('leila-haddad', 'pause', { component: 'api' })
  assert.deepEqual([one.status, two.status, data().ask.do], [202, 202, 'rollback'], 'the second order waits, and does not go over the first')
  look(5)
  await w.until('the second one is given', () => data().ask.do === 'pause')
  look(5)
  assert.deepEqual([state().main!.version, state().next?.version ?? 'nothing beside it', state().paused, state().left], ['v1.0.0', 'v1.1.0', ['api'], 'v1.1.0'])
  await w.until('both hear it', async () => (await program.pave.records.sql`select 1 from entries where record in ${program.pave.records.sql([one.record, two.record])} and what in ('calls-went-back', 'done')`).length >= 2, () => { w.approve() })
})

test('Security stops refunds, and seconds later Leila wants it back: only Security starts it, also before Git has the line', async t => {
  const { call, look, state } = await scene(t, 'v1.0.0', 'v1.1.0')
  assert.equal((await call('amara-nwosu', 'pause')).status, 202)
  look(5)
  assert.deepEqual(state().paused, ['*'])
  for (const body of [{}, { component: 'api' }]) assert.equal((await call('leila-haddad', 'resume', body)).status, 403, JSON.stringify(body))
  assert.equal((await call('amara-nwosu', 'resume')).status, 202)
  look(5)
  assert.deepEqual(state().paused, [])
})
