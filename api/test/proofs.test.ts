// The record in test/record is a real one: GitHub signed it for a public test image of the project Kyverno. So the real command decides here, and nothing is played.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { BUNDLE, EMPTY, MANIFEST, sha256 } from '../registry.ts'
import { BUILD_RECORD, CannotLook, NoProof, PARTS_LIST, besideImage, proofChecker, workflow } from '../proofs.ts'
import { fakeRegistry } from './fake-registry.ts'

const record = (name: string) => readFileSync(new URL(`record/${name}`, import.meta.url))
const bytes = record('manifest.json'), image = { bytes, digest: sha256(bytes) }, bundle = JSON.parse(record('bundle.json').toString())
const trust = new URL('../trusted_root.json', import.meta.url).pathname, kyverno = { name: 'kyverno', number: '68448710' }
const signer = 'https://github.com/kyverno/test-images/.github/workflows/cosign.yml@refs/heads/main'
const right = { type: BUILD_RECORD, signers: [workflow('platform-workflows', 'app.yml', 'v1.3.0'), signer], repository: 'test-images', branch: 'main' }
const check = proofChecker({ trust, owner: kyverno })

test('a real record counts for the right workflow, repository and branch', async () => {
  const found = await check(image, [bundle], right)
  assert.equal(found.signer, signer)
  assert.equal(found.repository, 'test-images')
  assert.equal(found.branch, 'main')
  assert.match(found.commit, /^[0-9a-f]{40}$/)
  assert.match(found.run, /\/actions\/runs\/\d+/)
})

test('another workflow, version, repository, branch, kind of statement or organisation does not count', async () => {
  for (const wrong of [
    { ...right, signers: [workflow('platform-workflows', 'app.yml', 'v1.3.0')] }, { ...right, signers: [signer.replace('main', 'mai')] }, { ...right, signers: [signer.replace('cosign.yml', 'cosignXyml')] }, { ...right, signers: [] },
    { ...right, repository: 'product-api-refunds' }, { ...right, branch: 'other' }, { ...right, type: PARTS_LIST },
  ]) await assert.rejects(check(image, [bundle], wrong), NoProof, JSON.stringify(wrong))
  await assert.rejects(proofChecker({ trust, owner: { ...kyverno, number: '1' } })(image, [bundle], right), /another kyverno/)
})

test('Two repositories had the same name, one after the other: the number has to be the right one too', async () => {
  assert.equal((await check(image, [bundle], { ...right, number: '1285942437' })).repository, 'test-images')
  for (const number of ['1', '']) await assert.rejects(check(image, [bundle], { ...right, number }), /signed in another repository with the name test-images/, number)
})

test('another image, or a statement somebody changed, does not count, and a bad one beside a good one does no harm', async () => {
  const other = Buffer.from(bytes.toString().replace('"schemaVersion": 2', '"schemaVersion":  2'))
  await assert.rejects(check({ bytes: other, digest: sha256(other) }, [bundle], right), NoProof)
  await assert.rejects(check({ bytes: other, digest: image.digest }, [bundle], right), /not the image/)
  const statement = JSON.parse(Buffer.from(bundle.dsseEnvelope.payload, 'base64').toString())
  const changed = structuredClone(bundle)
  changed.dsseEnvelope.payload = Buffer.from(JSON.stringify({ ...statement, predicate: {} })).toString('base64')
  await assert.rejects(check(image, [changed], right), NoProof)
  assert.equal((await check(image, [changed, bundle, { nonsense: true }], right)).signer, signer)
})

test('a file on our disk counts like a document that we hold, and only under its own digest', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'signed-')), file = join(folder, 'one'), other = join(folder, 'other'), more = Buffer.concat([bytes, Buffer.from(' ')])
  t.after(() => rmSync(folder, { recursive: true }))
  writeFileSync(file, bytes); writeFileSync(other, more)
  assert.equal((await check({ file, digest: image.digest }, [bundle], right)).signer, signer)
  assert.deepEqual(readFileSync(file), bytes, 'whoever laid it there takes it away')
  await assert.rejects(check({ file: other, digest: sha256(more) }, [bundle], right), NoProof, 'nobody signed this one')
  await assert.rejects(check({ file: other, digest: image.digest }, [bundle], right), NoProof, 'the digest of one, and the bytes of another')
  await assert.rejects(check({ file, digest: sha256(more) }, [bundle], right), /signed for another file/, 'the command says yes to the file, and we were asked about another digest')
})

test('when we can\'t look, that is our trouble and not a no', async () => {
  await assert.rejects(proofChecker({ trust, owner: kyverno, gh: '/nowhere/gh' })(image, [bundle], right), CannotLook)
})

test('statements are found beside an image in a registry', async t => {
  const fake = await fakeRegistry()
  t.after(fake.close)
  const repo = 'pavedroads/product-api-refunds', digest = fake.manifest(repo, JSON.parse('{"schemaVersion":2,"mediaType":"' + MANIFEST + '"}'))
  const layer = { mediaType: BUNDLE, ...fake.blob(repo, JSON.stringify(bundle)) }, config = { mediaType: EMPTY, ...fake.blob(repo, '{}') }
  const proof = fake.manifest(repo, { schemaVersion: 2, mediaType: MANIFEST, artifactType: BUNDLE, config, layers: [layer], subject: { mediaType: MANIFEST, digest, size: 1 } })
  fake.manifest(repo, { schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [{ mediaType: MANIFEST, digest: proof, size: 1, artifactType: BUNDLE }] }, digest.replace(':', '-'))
  const found = await besideImage(fake.registry, repo, digest)
  assert.equal(found.image.digest, digest)
  assert.deepEqual(found.bundles, [bundle])
})
