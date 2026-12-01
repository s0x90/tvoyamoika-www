const assert = require('node:assert/strict')
const test = require('node:test')
const pruneRegistry = require('./registry-retention.cjs')

function version(id, tags, age = id) {
  const created_at = new Date(Date.UTC(2026, 0, 1, 0, age)).toISOString()
  return { id, created_at, metadata: { container: { tags } } }
}

function fixture(versions, ownerType = 'User') {
  const deleted = []
  const route = `/${ownerType === 'Organization' ? 'orgs' : 'users'}/{owner}/packages/container/{package_name}/versions`
  const scope = { owner: 'Example', package_name: 'site' }
  const core = { info() {} }
  const context = { repo: { owner: 'Example', repo: 'Site' }, payload: { repository: { owner: { type: ownerType } } } }
  const github = {
    async paginate(path, options) {
      assert.equal(path, `GET ${route}`)
      assert.deepEqual(options, { ...scope, per_page: 100 })
      return versions
    },
    async request(path, { version_id, ...options }) {
      assert.equal(path, `DELETE ${route}/{version_id}`)
      assert.deepEqual(options, scope)
      deleted.push(version_id)
    },
  }
  return { github, context, core, deleted }
}

test('protects five tagged versions when newer untagged manifests span multiple pages', async () => {
  const tagged = Array.from({ length: 7 }, (_, index) => version(index + 1, [`v1.0.${index}`]))
  const untagged = Array.from({ length: 120 }, (_, index) => version(index + 8, []))
  const run = fixture([...tagged, ...untagged])
  await pruneRegistry(run)
  assert.deepEqual(run.deleted, [2, 1, ...Array.from({ length: 48 }, (_, index) => 127 - index)])
})

test('keeps tagged versions with equal timestamps in deterministic ID order', async () => {
  const tagged = Array.from({ length: 6 }, (_, index) => version(index + 1, [`v1.0.${index}`], 0))
  const run = fixture(tagged, 'Organization')
  await pruneRegistry(run)
  assert.deepEqual(run.deleted, [1])
})

test('validates every manifest before issuing a deletion', async () => {
  const run = fixture([version(1, []), { id: 2, metadata: {}, created_at: '2026-01-02T00:00:00Z' }])
  await assert.rejects(pruneRegistry(run), /Invalid GHCR version metadata for version 2/)
  assert.deepEqual(run.deleted, [])
})
