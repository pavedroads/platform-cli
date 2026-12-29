// An app has one name, and its repository at GitHub has another one. These are the scenarios of `apps` and `github-link` about it.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { parse } from 'yaml'
import { isApp, listOf, meantFor, newRepository, onGitHub, ownName, repositoryOf, withLine, withNews } from '../apps.ts'
import { signedBuild } from '../image.ts'
import { appFile } from './company.ts'
import { wentBack } from './kube.ts'
import { world } from './world.ts'

const LINES = `# who owns what
.github: {team: platform, visibility: public}
company-org: platform
product-api-loyalty: merchants
product-api-old-one: {team: checkout, retired: 2026-11-01}
product-api-payments: {team: checkout, visibility: private}
product-job-payouts: settlement
team-checkout: checkout
`

test('One list says which repository belongs to which app, by the name of the app', () => {
  const list = listOf(LINES)
  assert.deepEqual([...list], [
    ['.github', { team: 'platform', repository: '.github' }], ['company-org', { team: 'platform', repository: 'company-org' }], ['loyalty', { team: 'merchants', repository: 'product-api-loyalty' }], ['old-one', { team: 'checkout', repository: 'product-api-old-one', retired: '2026-11-01' }],
    ['payments', { team: 'checkout', repository: 'product-api-payments' }], ['payouts', { team: 'settlement', repository: 'product-job-payouts' }], ['team-checkout', { team: 'checkout', repository: 'team-checkout' }],
  ])
  assert.deepEqual(['payments', 'product-api-payments', 'payouts', 'company-org', 'no-name-of-ours'].map(name => repositoryOf(list, name)), ['product-api-payments', 'product-api-payments', 'product-job-payouts', 'company-org', 'no-name-of-ours'])
  assert.equal(onGitHub(list, 'payments', '/pull/3'), 'https://github.com/pavedroads/product-api-payments/pull/3')
  assert.equal(newRepository({ type: 'web', name: 'desk' }), 'product-web-desk')
  assert.deepEqual(['product-api-payouts/payout-file', 'payouts/payout-file', 'refunds', 'company-org', 'team-checkout', 'product-api-pave'].map(ownName), ['payouts/payout-file', 'payouts/payout-file', 'refunds', 'company-org', 'team-checkout', 'product-api-pave'])
  assert.deepEqual(['payments', 'product-api-payments', 'company-org', 'team-checkout', '.github'].map(isApp), [true, true, false, false, false])
  assert.deepEqual(['product-api-loyalty', 'product-loyalty', 'loyalty'].map(meantFor), ['loyalty', 'loyalty', undefined])
})

test('Two lines for one app count for nobody, whatever they look like', () => {
  for (const two of [
    'product-api-payments: checkout\nproduct-web-payments: merchants\n', 'product-web-payments: merchants\nproduct-api-payments: {team: checkout, retired: 2026-11-01}\n', 'payments: checkout\nproduct-api-payments: checkout\n',
    'product-api-payments: merchants\npayments: merchants\nproduct-web-payments: checkout\n',
  ]) {
    const list = listOf(`${two}product-api-ledger: settlement\n`)
    assert.deepEqual([...list], [['payments', { team: '', repository: '' }], ['ledger', { team: 'settlement', repository: 'product-api-ledger' }]], two)
    assert.deepEqual(['payments', 'product-api-payments', 'product-web-payments'].map(name => repositoryOf(list, name)), ['', '', ''], two)
  }
  assert.deepEqual([...listOf(undefined)], [])
  assert.deepEqual(listOf('product-api-payments:\n').get('payments'), { team: undefined, repository: 'product-api-payments' }, 'a line without a team stops nobody else')
})

test('Two lines for one app, product-api-refunds and product-web-refunds: nothing goes into it or out of it, and every other app goes on', async t => {
  const w = await scene(t), program = await w.start(), get = (path: string) => w.call(program, 'leila-haddad', 'GET', path)
  w.github.addRepo('product-web-refunds', { 'app.yaml': appFile() }); w.github.addRepo('product-api-payments', { 'app.yaml': appFile('payments', 'checkout') })
  w.github.commit('company-org', { 'repositories.yaml': `${w.github.file('company-org', 'repositories.yaml')}product-web-refunds: merchants\n` })
  w.build('product-web-refunds', 'v1.0.0'); w.build('product-api-refunds', 'v1.0.0')
  // Pave asks one repository after the other. Between two builds of payments it asked them all.
  for (const version of ['v1.0.0', 'v1.0.1']) {
    const { image } = w.build('payments', version)
    await w.until('payments goes on', async () => (await program.pave.records.sql`select 1 from entries where what = 'proofs-count' and data->>'image' = ${image}`)[0], () => { w.approve(); w.deploy() })
  }
  assert.deepEqual([...await program.pave.records.sql`select app from records where app <> 'payments'`], [])
  assert.deepEqual((await Promise.all(['/v1/apps', '/v1/teams/checkout', '/v1/waiting'].map(get))).map(said => said.status), [200, 200, 200])
  await assert.rejects(program.pave.github.with('refunds', { contents: 'read' }).get(''), { message: 'company-org has more than one line for refunds', status: 404 }, 'GitHub is not even asked')
  const no = await Promise.all([get('/v1/apps/refunds'), w.call(program, 'leila-haddad', 'POST', '/v1/releases', { app: 'refunds' }), w.call(program, 'leila-haddad', 'POST', '/v1/apps', { name: 'refunds', team: 'checkout', type: 'api', language: 'node', purpose: 'Takes a name', tier: 'low', data: 'internal' })])
  const why = 'company-org has more than one line for refunds. Until only one is left, nobody can say whose it is, and nothing of it changes.'
  assert.deepEqual(no.map(said => [said.status, said.body.message]), [[404, why], [404, why], [409, 'refunds has a line in company-org already. A name is never given twice.']])
})

test('One line changes, and the rest of it stays: who owns it, and that it ended', () => {
  assert.equal(withNews(LINES, 'payments', { team: 'settlement' }), LINES.replace('{team: checkout, visibility: private}', '{team: settlement, visibility: private}'))
  assert.equal(withNews(LINES, 'payments', { team: 'checkout', retired: '2026-12-25T09:00:00.000Z' }), LINES.replace('{team: checkout, visibility: private}', '{team: checkout, visibility: private, retired: 2026-12-25}'))
  assert.equal(withNews(LINES, 'loyalty', { team: 'checkout' }), LINES.replace('product-api-loyalty: merchants', 'product-api-loyalty: checkout'))
  assert.equal(withNews(LINES, '.github', { team: 'security' }), LINES.replace('{team: platform, visibility: public}', '{team: security, visibility: public}'))
  assert.throws(() => withNews(LINES, 'fees', { team: 'checkout' }), /fees has no line of its own/)
  assert.throws(() => withNews('product-api-payments:\n  team: checkout\n', 'payments', { team: 'settlement' }), /payments has no line of its own/, 'nobody hears that it moved while it stands there as before')
  assert.equal(withLine(LINES, 'product-web-desk', 'settlement'), LINES.replace('team-checkout:', 'product-web-desk: settlement\nteam-checkout:'))
})

/** refunds, with its line in company-org and its repository. */
async function scene(t: TestContext) {
  const w = await world(t)
  w.github.commit('company-org', { 'repositories.yaml': `${w.github.file('company-org', 'repositories.yaml')}product-api-refunds: checkout\n` })
  w.github.addRepo('product-api-refunds', { 'app.yaml': appFile() })
  return w
}

test('loyalty starts: company-org, GitHub and the laptop say product-api-loyalty, everything else says loyalty, from its first line to its customers', async t => {
  const w = await world(t), program = await w.start(), { records } = program.pave, turn = () => { w.approve(title => /production/.test(title)); w.people(); w.deploy(); w.scanner() }, call = (method: string, path: string, body?: object) => w.call(program, 'leila-haddad', method, path, body)
  const app = { name: 'loyalty', team: 'checkout', type: 'api', language: 'node', purpose: 'Remembers who comes back', tier: 'low', data: 'internal' }, plan = await call('POST', '/v1/apps?plan=yes', app), said = await call('POST', '/v1/apps', app)
  assert.equal(plan.body.would[0], 'repository pavedroads/product-api-loyalty')
  assert.equal((await call('GET', '/v1/apps/loyalty')).body.links.code, 'https://github.com/pavedroads/product-api-loyalty', 'also before company-org has the line')
  await w.until('the first files', () => w.github.repos.has('product-api-loyalty') && w.github.file('product-api-loyalty', 'app.yaml'), turn)
  assert.match(w.github.file('company-org', 'repositories.yaml')!, /^product-api-loyalty: checkout$/m)
  assert.deepEqual([parse(w.github.file('product-api-loyalty', 'app.yaml')!).name, w.github.repos.has('loyalty')], ['loyalty', false])
  const { image } = w.build('loyalty')
  await w.until('it runs in staging', async () => (await records.sql`select 1 from records where ask = 'image' and state = 'done'`)[0], turn)
  await w.until('the ask ends', async () => (await records.row(said.body.record))!.state === 'done')
  const entries = (await call('GET', `/v1/records/${said.body.record}`)).body.entries
  assert.deepEqual(entries.slice(1, -1).map((entry: any) => entry.data.says), ['the name is yours', 'repository ready: https://github.com/pavedroads/product-api-loyalty', 'first files are in it, and the first build begins', 'v1.0.0 runs in development'])
  assert.deepEqual([...w.github.main('platform-deployments').tree.keys()].filter(path => path.startsWith('apps/')), ['apps/loyalty/development.yaml', 'apps/loyalty/staging.yaml'])
  assert.deepEqual(w.github.repo('security-scanning').events.filter(event => event.payload.app).map(event => event.payload.app), ['loyalty'])

  w.kube.healthy('loyalty', 'staging', 31)
  const release = (await call('POST', '/v1/releases', { app: 'loyalty' })).body.record
  await w.until('the request', () => w.github.repo('platform-deployments').pulls.at(-1)!.title === 'Release loyalty v1.0.0 to production')
  w.approve(); await w.call(program, 'approval', 'POST', '/v1/approval/answers', { record: release, answer: 'yes', by: 'sofia-marques' })
  await w.until('Git names it', () => w.github.file('platform-deployments', 'apps/loyalty/production.yaml'))
  w.deploy(); w.kube.healthy('loyalty', 'production')
  await w.until('Latest', async () => (await records.row(release))!.state === 'done')
  assert.deepEqual([parse(w.github.file('platform-deployments', 'apps/loyalty/production.yaml')!).image, w.github.repo('product-api-loyalty').releases[0]!.draft, w.github.repo('product-api-loyalty').refs.has('tags/v1.0.0')], [image, false, true])
  assert.deepEqual([...await records.sql`select app, state from records where app <> 'loyalty' or state <> 'done'`], [])
  const marks = (await records.sql<{ source: string }[]>`select source from seen`).map(row => row.source)
  assert.deepEqual([marks.includes('runs:loyalty'), marks.filter(mark => mark.includes('product-'))], [true, []], 'each mark has the name of the app')
})

test('The line of loyalty came into company-org a moment ago, and Pave still has the list from before: it reads that once more, and finds the repository', async t => {
  const w = await world(t), list = `${w.github.file('company-org', 'repositories.yaml')}product-api-loyalty: checkout\n`
  w.parts.fresh = 60_000
  const { pave } = w.pave(), repo = pave.github.with('loyalty', { contents: 'read' })
  await assert.rejects(repo.get(''), { status: 422 })
  w.github.commit('company-org', { 'repositories.yaml': list }); w.github.addRepo('product-api-loyalty')
  assert.equal((await repo.get('')).name, 'product-api-loyalty')
})

test('The same for the first image of loyalty: Pave finds it in the store, although its list is from before', async t => {
  const w = await world(t), list = `${w.github.file('company-org', 'repositories.yaml')}product-api-loyalty: checkout\n`
  w.parts.fresh = 60_000
  const { pave } = w.pave()
  await assert.rejects(pave.github.with('loyalty', { contents: 'read' }).get(''), { status: 422 })
  w.github.commit('company-org', { 'repositories.yaml': list }); w.github.addRepo('product-api-loyalty')
  assert.match((await signedBuild(pave, 'loyalty', { image: w.build('loyalty').image, build: 'v1.3.0' }, 'main')).commit, /^[0-9a-f]{40}$/)
})

test('An older version: every page shows it, people can go back to it, and nobody asks our store for its image', async t => {
  const w = await scene(t), program = await w.start(), { records } = program.pave, { registry } = w.registry, document = registry.document, asked = new Set<string>()
  const call = async (who: string, method: string, path: string, body?: object) => { const said = await w.call(program, who, method, path, body); assert.ok(said.status < 300, `${path}: ${JSON.stringify(said.body)}`); return said.body }
  const production = () => parse(w.github.file('platform-deployments', 'apps/refunds/production.yaml') ?? 'null'), ended = async (record: string) => (await records.row(record))!.state === 'done'
  const live = async (version: string): Promise<{ image: string; records: string[] }> => {
    w.github.commit('product-api-refunds', { 'src/main.ts': version }, `Change ${version}`)
    const { image } = w.build('refunds', version), built = await w.until(`${version} is in staging`, async () => (await records.sql<{ record: string }[]>`select r.record from records r join entries e on e.record = r.record and e.n = 1 where r.state = 'done' and e.data->>'image' = ${image}`)[0], () => { w.approve(title => /production/.test(title)); w.deploy(); w.scanner() })
    w.kube.healthy('refunds', 'staging', 31)
    const { record } = await call('leila-haddad', 'POST', '/v1/releases', { app: 'refunds' })
    await call('approval', 'POST', '/v1/approval/answers', { record, answer: 'yes', by: 'sofia-marques' })
    await w.until(`Git names ${version}`, () => production()?.version === version, () => w.approve())
    w.deploy(); w.kube.healthy('refunds', 'production')
    await w.until(`${version} is Latest`, () => ended(record))
    return { image, records: [built.record, record] }
  }
  const first = await live('v1.0.0')
  registry.document = (repo, ref) => { asked.add(ref); return document(repo, ref) }
  const next = await live('v1.1.0'), { versions } = await call('owen-price', 'GET', '/v1/apps/refunds/releases')
  assert.deepEqual(versions.map((one: any) => [one.version, one.word]), [['v1.1.0', 'Latest'], ['v1.0.0', 'Older']])
  for (const path of ['/v1/apps/refunds', '/v1/apps/refunds/why', '/v1/apps/refunds/security', '/v1/records?about=refunds/api', ...[...first.records, ...next.records].map(record => `/v1/records/${record}`)]) await call('owen-price', 'GET', path)
  const { record } = await call('chloe-dubois', 'POST', '/v1/apps/refunds/rollback', { reason: 'INC-209' })
  w.kube.state('refunds', 'production', state => ({ step: 'returned', share: 100, next: state.healthy[1], healthy: [state.healthy[1]!], ...wentBack('v1.1.0', 'v1.0.0', 'chloe-dubois'), asked: w.kube.order('refunds', 'production').id }))
  await w.until('it is back', () => ended(record), () => w.approve())
  assert.deepEqual([production().image, asked.has(next.image), asked.has(first.image)], [first.image, true, false])
})

/** What Pave says about an image that a run in product-api-refunds asks for. */
async function verdicts(t: TestContext) {
  const w = await scene(t), program = await w.start(), { records } = program.pave
  return async (version: string, more: object): Promise<string> => {
    const { image } = w.build('refunds', version, more)
    return w.until(`a word about ${version}`, async () => {
      const [row] = await records.sql<{ record: string; state: string }[]>`select r.record, r.state from records r join entries e on e.record = r.record and e.n = 1 where r.ask = 'image' and e.data->>'image' = ${image}`
      return row && (row.state === 'refused' ? (await records.entries(row.record)).at(-1)!.data.text : (await records.entries(row.record)).some(entry => entry.what === 'proofs-count') && 'counts')
    })
  }
}
const NO = 'There is no build record that counts for this image'

test('An image is one of refunds when its record names product-api-refunds, and no other name counts', async t => {
  const verdict = await verdicts(t)
  assert.equal(await verdict('v1.0.0', {}), 'counts')
  for (const [n, signed] of ['refunds', 'app-api-refunds', 'product-web-refunds', 'product-api-refund', 'product-api-payments', 'company-org'].entries()) assert.equal(await verdict(`v1.1.${n}`, { signed }), NO, signed)
})

test('Somebody else had the name product-api-refunds: what that repository built never runs as refunds, because GitHub gave it another number', async t => {
  const verdict = await verdicts(t)
  assert.equal(await verdict('v1.0.0', { number: '1' }), NO)
  assert.equal(await verdict('v1.0.1', {}), 'counts')
})
