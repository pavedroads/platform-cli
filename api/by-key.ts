// The emergency key moves an app without Pave. Afterwards Pave puts Git right and writes down who did it, so nothing brings the bad version back.
import { goodOne, stillNamed } from '../releases/releases.ts'
import type { Stand } from './maps.ts'
import type { Pave } from './pave.ts'
import { whose } from './rights.ts'

const REASON = 'The emergency key was used'

/** One record for each use, as long as what it did still holds and Git does not say it. The release controller tells us of it with `uses`. */
export async function afterTheKey(pave: Pave, all: Stand[]): Promise<void> {
  for (const { app, environment, state, wish: { release } } of all) for (const use of environment === 'production' && state?.main ? state.uses ?? [] : []) {
    const { paused, lines } = state!, good = goodOne(state!)!, back = use.do === 'back'
    // Only the version that people left goes out of Git. What somebody brought in after it stays.
    if (back ? !stillNamed(state!, release) : !paused.includes('*') || lines.includes('*')) continue
    // Whatever somebody asked Pave for since then says more than the key does.
    const { sql } = pave.records, [since] = await sql`select 1 from records where app = ${app} and ask in ${sql(back ? ['rollback'] : ['pause', 'resume'])} and asked_at > ${new Date(use.at)} limit 1`
    if (since) continue
    const org = await pave.org(), person = whose(org, use.who), team = org.owned.get(app)?.team
    const ask = { app, team, person, reason: REASON, caller: 'by-hand', key: `${app} ${use.at}` }, from = release.version
    const undo = { do: 'rollback', environment, from, to: { version: good.version, image: good.image } }
    const { record } = await pave.records.begin(back
      ? { ...ask, ask: 'rollback', what: { from, to: good.version, key: use.at }, steps: ['tell', 'git-back', 'pages'].map(name => ({ name, input: undo })) }
      : { ...ask, ask: 'pause', what: { environment, key: use.at }, steps: ['tell', 'paused-line'].map(name => ({ name, input: { do: 'pause', environment } })) })
    void pave.steps.go(record)
  }
}
