import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { startMock } from './mock-server.mjs'

const run = promisify(execFile)
const ENTRY = new URL('../entrypoint.sh', import.meta.url).pathname
let mock
let base

before(async () => {
  mock = await startMock()
  base = `http://127.0.0.1:${mock.port}`
})
after(() => mock.server.close())

async function action(env) {
  const out = join(mkdtempSync(join(tmpdir(), 'npba-')), 'out')
  const { stdout } = await run('bash', [ENTRY], {
    env: {
      PATH: process.env.PATH,
      HOSTING: 'vercel',
      NEON_API_KEY: 'neon-key',
      NEON_PROJECT_ID: 'proj-1',
      VERCEL_TOKEN: 'vercel-token',
      VERCEL_PROJECT_ID: 'prj-v',
      VERCEL_TEAM_ID: 'team-1',
      GIT_BRANCH: 'Feature/Login_Page',
      GIT_SHA: 'abc123',
      REF_TYPE: 'branch',
      NEON_API_URL: `${base}/neon`,
      VERCEL_API_URL: `${base}/vercel`,
      GITHUB_OUTPUT: out,
      ...env,
    },
  })
  let outputs = {}
  try {
    outputs = Object.fromEntries(readFileSync(out, 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
  } catch {}
  return { stdout, outputs }
}

test('push makes the branch, gives it its own password, writes both addresses and deploys again', async () => {
  const { stdout, outputs } = await action({ EVENT: 'push' })
  assert.match(stdout, /Created the Neon branch preview\/feature-login-page\./)
  assert.match(stdout, /Gave preview\/feature-login-page its own database password/)
  assert.match(stdout, /Wrote the database address for Feature\/Login_Page only, and deployed it again\./)
  const branch = mock.state.branches.find((b) => b.name === 'preview/feature-login-page')
  assert.ok(branch)
  assert.notEqual(mock.state.passwords[branch.id], mock.state.passwords['br-main'])
  assert.equal(mock.state.passwords['br-main'], 'prodpass')
  const keys = mock.state.envs.filter((e) => e.gitBranch === 'Feature/Login_Page').map((e) => e.key).sort()
  assert.deepEqual(keys, ['DATABASE_URL', 'DATABASE_URL_UNPOOLED'])
  for (const e of mock.state.envs) {
    assert.deepEqual(e.target, ['preview'])
    assert.equal(e.type, 'encrypted')
    assert.ok(!e.value.includes('prodpass'))
  }
  assert.equal(mock.state.deployments.length, 1)
  assert.deepEqual(mock.state.deployments[0].gitSource, { type: 'github', repoId: 42, ref: 'Feature/Login_Page', sha: 'abc123' })
  assert.equal(outputs['neon-branch'], 'preview/feature-login-page')
  assert.equal(outputs.created, 'true')
  assert.match(outputs['database-url'], /-pooler\./)
  assert.ok(stdout.includes(`::add-mask::${outputs['database-url']}`))
  assert.ok(stdout.includes(`::add-mask::${outputs['database-url-unpooled']}`))
})

test('a second push changes nothing', async () => {
  const { stdout, outputs } = await action({ EVENT: 'push' })
  assert.match(stdout, /already exists\./)
  assert.match(stdout, /is already in place\./)
  assert.equal(mock.state.deployments.length, 1)
  assert.equal(outputs.created, 'false')
})

test('without a hosting token only the Neon branch is made', async () => {
  const before = mock.state.envs.length
  const { stdout } = await action({ EVENT: 'push', GIT_BRANCH: 'other', VERCEL_TOKEN: '' })
  assert.match(stdout, /Created the Neon branch preview\/other\./)
  assert.match(stdout, /No vercel-token input/)
  assert.equal(mock.state.envs.length, before)
})

test('a deleted tag does nothing', async () => {
  const calls = mock.state.calls.length
  const { stdout } = await action({ EVENT: 'delete', REF_TYPE: 'tag' })
  assert.match(stdout, /not a branch: nothing to do/)
  assert.equal(mock.state.calls.length, calls)
})

test('a deleted branch removes its addresses and its Neon branch', async () => {
  const { stdout, outputs } = await action({ EVENT: 'delete' })
  assert.match(stdout, /Removed the database address of Feature\/Login_Page\. Deleted the Neon branch preview\/feature-login-page\./)
  assert.equal(mock.state.envs.filter((e) => e.gitBranch === 'Feature/Login_Page').length, 0)
  assert.ok(!mock.state.branches.some((b) => b.name === 'preview/feature-login-page'))
  assert.equal(outputs.deleted, 'true')
})

test('a key that cannot reach the project fails', async () => {
  await assert.rejects(action({ EVENT: 'push', NEON_PROJECT_ID: 'proj-2' }), /cannot reach the Neon project proj-2/)
})
