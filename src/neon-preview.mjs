// Makes, reads and removes the Neon branch of a git branch. NEON_API_KEY is best a key scoped to
// one Neon project, which cannot delete the project; NEON_PROJECT_ID names that project, since a
// scoped key cannot list projects. Both live only in GitHub Actions secrets, never in a preview.
// Ported from cimiento (src/scaffold/templates/neon-preview.ts); the calls are the same.

const API = process.env.NEON_API_URL || 'https://console.neon.tech/api/v2'

/** preview/ and the git branch in lowercase letters, digits and dashes. */
export function previewBranchName(gitBranch) {
  const slug = gitBranch.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `preview/${slug || 'branch'}`
}

async function neon(path, init = {}) {
  const key = process.env.NEON_API_KEY
  if (!key) throw new Error('The neon-api-key input is empty.')
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${key}`, accept: 'application/json', 'content-type': 'application/json' },
  })
  if (res.status === 404) return undefined
  if (!res.ok) throw new Error(`Neon answered ${res.status} to ${init.method || 'GET'} ${path.split('?')[0]}.`)
  return res.json()
}

function projectId() {
  const id = process.env.NEON_PROJECT_ID
  if (!id) throw new Error('The neon-project-id input is empty.')
  return id
}

let reached = false

/** The key must reach the project; a scoped key answers 404 for any other. */
async function reach() {
  if (reached) return
  if (!(await neon(`/projects/${projectId()}`))) throw new Error(`NEON_API_KEY cannot reach the Neon project ${projectId()}; use a key scoped to it.`)
  reached = true
}

async function findBranch(name) {
  await reach()
  const branches = (await neon(`/projects/${projectId()}/branches`))?.branches ?? []
  return branches.find((b) => b.name === name)
}

/** Waits until Neon has finished each operation; it refuses changes to a branch until then. */
async function settle(operations, what) {
  for (const op of operations ?? []) {
    for (let i = 0; ; i++) {
      const status = (await neon(`/projects/${projectId()}/operations/${op.id}`))?.operation?.status
      if (status === 'finished' || status === 'skipped') break
      if (status === 'failed' || status === 'error' || status === 'cancelled') throw new Error(`Neon could not ${what}.`)
      if (i >= 60) throw new Error(`Neon took more than two minutes to ${what}.`)
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
  }
}

/** The Neon branch of a git branch, made once. */
export async function ensurePreviewBranch(gitBranch) {
  const name = previewBranchName(gitBranch)
  const found = await findBranch(name)
  if (found) return { name, id: found.id, created: false }
  const made = await neon(`/projects/${projectId()}/branches`, { method: 'POST', body: JSON.stringify({ branch: { name }, endpoints: [{ type: 'read_write' }] }) })
  if (!made?.branch?.id) throw new Error(`Neon made no branch ${name}.`)
  await settle(made.operations, `make the branch ${name}`)
  return { name, id: made.branch.id, created: true }
}

async function database(branchId) {
  return (await neon(`/projects/${projectId()}/branches/${branchId}/databases`))?.databases?.[0] ?? { name: 'neondb', owner_name: 'neondb_owner' }
}

async function address(branchId, db, pooled) {
  const query = new URLSearchParams({ branch_id: branchId, database_name: db.name, role_name: db.owner_name, pooled: String(pooled) })
  const uri = (await neon(`/projects/${projectId()}/connection_uri?${query}`))?.uri
  if (!uri) throw new Error(`Neon gave no address for the branch ${branchId}.`)
  return uri
}

/** The pooled and direct addresses of a branch. */
export async function branchAddresses(branchId) {
  const db = await database(branchId)
  return { DATABASE_URL: await address(branchId, db, true), DATABASE_URL_UNPOOLED: await address(branchId, db, false) }
}

/**
 * A new Neon branch keeps the role passwords of the branch it was made from, so the address of a
 * preview branch would also open production. This gives the preview branch's role its own
 * password, once: true when it did, false when the password was already its own.
 */
export async function ensureOwnPassword(branchId) {
  await reach()
  const branches = (await neon(`/projects/${projectId()}/branches`))?.branches ?? []
  const production = branches.find((b) => b.default)
  if (!production || production.id === branchId) throw new Error('The Neon project has no production branch besides this one.')
  const db = await database(branchId)
  const mine = new URL(await address(branchId, db, false)).password
  const theirs = new URL(await address(production.id, db, false)).password
  if (mine !== theirs) return false
  const reset = await neon(`/projects/${projectId()}/branches/${branchId}/roles/${encodeURIComponent(db.owner_name)}/reset_password`, { method: 'POST' })
  if (!reset) throw new Error(`Neon has no role ${db.owner_name} on the branch ${branchId}.`)
  // The new password works once Neon has finished applying it.
  await settle(reset.operations, `give the branch ${branchId} its own password`)
  return true
}

/** Removes the Neon branch of a deleted git branch. */
export async function deletePreviewBranch(gitBranch) {
  const name = previewBranchName(gitBranch)
  const found = await findBranch(name)
  if (!found) return { name, deleted: false }
  await neon(`/projects/${projectId()}/branches/${found.id}`, { method: 'DELETE' })
  return { name, deleted: true }
}
