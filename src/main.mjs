// Run by the action on every push of a branch besides production, and on every deleted branch.
// It writes only the branch's own addresses into the hosting env, for that git branch only, so a
// preview never holds a Neon key. The hosting token is optional: without it the action only makes
// and removes the Neon branch. Ported from cimiento's preview database workflow.
import { appendFileSync } from 'node:fs'
import { branchAddresses, deletePreviewBranch, ensureOwnPassword, ensurePreviewBranch } from './neon-preview.mjs'

const KEYS = ['DATABASE_URL', 'DATABASE_URL_UNPOOLED']
const branch = process.env.GIT_BRANCH
const hosting = process.env.HOSTING

const INPUT = {
  VERCEL_TOKEN: 'vercel-token',
  VERCEL_PROJECT_ID: 'vercel-project-id',
  VERCEL_TEAM_ID: 'vercel-team-id',
  NETLIFY_AUTH_TOKEN: 'netlify-auth-token',
  NETLIFY_SITE_ID: 'netlify-site-id',
}

function need(name) {
  const value = process.env[name]
  if (!value) throw new Error(`The ${INPUT[name] ?? name} input is empty.`)
  return value
}

/** Step outputs. Database addresses are masked in the log before they are written. */
function output(values, secret = []) {
  for (const key of secret) if (values[key]) console.log(`::add-mask::${values[key]}`)
  const file = process.env.GITHUB_OUTPUT
  if (!file) return
  for (const [key, value] of Object.entries(values)) appendFileSync(file, `${key}=${value}\n`)
}

async function call(base, token, path, init = {}) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' },
  })
  if (!res.ok && res.status !== 404) throw new Error(`${hosting} answered ${res.status} to ${init.method || 'GET'} ${path.split('?')[0]}.`)
  return res.status === 204 || res.status === 404 ? undefined : res.json().catch(() => undefined)
}

const vercel = {
  base: process.env.VERCEL_API_URL || 'https://api.vercel.com',
  path(path) {
    return `${path}${path.includes('?') ? '&' : '?'}teamId=${encodeURIComponent(need('VERCEL_TEAM_ID'))}`
  },
  request(path, init) {
    return call(this.base, need('VERCEL_TOKEN'), this.path(path), init)
  },
  async entries() {
    const envs = (await this.request(`/v9/projects/${need('VERCEL_PROJECT_ID')}/env`))?.envs ?? []
    return envs.filter((e) => KEYS.includes(e.key) && e.gitBranch === branch)
  },
  async write(values) {
    for (const [key, value] of Object.entries(values)) {
      await this.request(`/v10/projects/${need('VERCEL_PROJECT_ID')}/env?upsert=true`, {
        method: 'POST',
        body: JSON.stringify({ key, value, type: 'encrypted', target: ['preview'], gitBranch: branch }),
      })
    }
  },
  /** Vercel reads env when it starts a build, so the branch is built again with its addresses. */
  async deploy() {
    const project = await this.request(`/v9/projects/${need('VERCEL_PROJECT_ID')}`)
    if (!project?.link?.repoId) throw new Error('The Vercel project is not linked to the repository.')
    await this.request('/v13/deployments', {
      method: 'POST',
      body: JSON.stringify({ name: project.name, project: project.id, gitSource: { type: 'github', repoId: project.link.repoId, ref: branch, sha: process.env.GIT_SHA } }),
    })
  },
  async remove() {
    for (const entry of await this.entries()) await this.request(`/v9/projects/${need('VERCEL_PROJECT_ID')}/env/${entry.id}`, { method: 'DELETE' })
  },
}

const netlify = {
  base: process.env.NETLIFY_API_URL || 'https://api.netlify.com/api/v1',
  request(path, init) {
    return call(this.base, need('NETLIFY_AUTH_TOKEN'), path, init)
  },
  async account() {
    const site = await this.request(`/sites/${need('NETLIFY_SITE_ID')}`)
    if (!site?.account_id) throw new Error('Netlify gave no team for the site.')
    return site.account_id
  },
  async all(account) {
    return (await this.request(`/accounts/${account}/env?site_id=${need('NETLIFY_SITE_ID')}`)) ?? []
  },
  async entries() {
    const account = await this.account()
    return (await this.all(account)).filter((e) => KEYS.includes(e.key) && (e.values ?? []).some((v) => v.context === 'branch' && v.context_parameter === branch))
  },
  async write(values) {
    const account = await this.account()
    const existing = await this.all(account)
    const site = need('NETLIFY_SITE_ID')
    for (const [key, value] of Object.entries(values)) {
      const entry = { context: 'branch', context_parameter: branch, value }
      if (existing.some((e) => e.key === key)) await this.request(`/accounts/${account}/env/${key}?site_id=${site}`, { method: 'PATCH', body: JSON.stringify(entry) })
      else await this.request(`/accounts/${account}/env?site_id=${site}`, { method: 'POST', body: JSON.stringify([{ key, values: [entry] }]) })
    }
  },
  /** Netlify reads env when it builds, so the branch is built again with its addresses. */
  async deploy() {
    await this.request(`/sites/${need('NETLIFY_SITE_ID')}/builds?branch=${encodeURIComponent(branch)}`, { method: 'POST' })
  },
  async remove() {
    const account = await this.account()
    for (const entry of await this.all(account)) {
      if (!KEYS.includes(entry.key)) continue
      for (const v of entry.values ?? []) {
        if (v.context !== 'branch' || v.context_parameter !== branch) continue
        await this.request(`/accounts/${account}/env/${entry.key}/value/${v.id}?site_id=${need('NETLIFY_SITE_ID')}`, { method: 'DELETE' })
      }
    }
  },
}

try {
  if (!branch) throw new Error('GIT_BRANCH is not set.')
  const host = hosting === 'netlify' ? netlify : hosting === 'vercel' ? vercel : undefined
  if (!host) throw new Error(`HOSTING is ${hosting}, not vercel or netlify.`)
  if (process.env.EVENT === 'delete') {
    const token = process.env[hosting === 'netlify' ? 'NETLIFY_AUTH_TOKEN' : 'VERCEL_TOKEN']
    if (token) await host.remove()
    const { name, deleted } = await deletePreviewBranch(branch)
    const address = token ? `Removed the database address of ${branch}.` : `No hosting token, so the database address of ${branch} in the hosting env is left as it is.`
    console.log(`${address} ${deleted ? `Deleted the Neon branch ${name}.` : `No Neon branch ${name}.`}`)
    output({ 'neon-branch': name, deleted: String(deleted) })
  } else {
    const { name, id, created } = await ensurePreviewBranch(branch)
    console.log(created ? `Created the Neon branch ${name}.` : `The Neon branch ${name} already exists.`)
    const token = hosting === 'netlify' ? 'NETLIFY_AUTH_TOKEN' : 'VERCEL_TOKEN'
    const own = `Gave ${name} its own database password, so its address cannot open production.`
    if (!process.env[token]) {
      // A branch made here has no address yet; an older one's address is left as it is.
      if (created && (await ensureOwnPassword(id))) console.log(own)
      // A hosting token is one a person makes; without it the address is not written.
      console.log(`No ${INPUT[token]} input, so the address of ${branch} is not written into the hosting env. Pass the token to have the action write it on every push.`)
    } else {
      // An address that still carries production's password is written again with the new one.
      const reset = await ensureOwnPassword(id)
      if (reset) console.log(own)
      if (reset || (await host.entries()).length < KEYS.length) {
        await host.write(await branchAddresses(id))
        await host.deploy()
        console.log(`Wrote the database address for ${branch} only, and deployed it again.`)
      } else {
        console.log(`The database address for ${branch} is already in place.`)
      }
    }
    const addresses = await branchAddresses(id)
    output(
      { 'neon-branch': name, 'neon-branch-id': id, created: String(created), 'database-url': addresses.DATABASE_URL, 'database-url-unpooled': addresses.DATABASE_URL_UNPOOLED },
      ['database-url', 'database-url-unpooled'],
    )
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
}
