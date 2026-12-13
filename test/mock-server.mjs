// A local stand-in for the Neon and Vercel APIs, so tests never call the real services.
// node test/mock-server.mjs <port> runs it on its own; startMock() runs it inside a test.
import http from 'node:http'

export function startMock(port = 0) {
  const state = {
    branches: [{ id: 'br-main', name: 'main', default: true }],
    passwords: { 'br-main': 'prodpass' },
    envs: [],
    deployments: [],
    calls: [],
    nextId: 1,
  }
  const send = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json' })
    res.end(body === undefined ? '' : JSON.stringify(body))
  }
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const url = new URL(req.url, 'http://mock')
      const p = url.pathname
      const body = raw ? JSON.parse(raw) : undefined
      state.calls.push(`${req.method} ${p}`)
      const auth = req.headers.authorization || ''
      if (p.startsWith('/neon/')) {
        if (auth !== 'Bearer neon-key') return send(res, 401, { message: 'bad key' })
        const rest = p.slice('/neon'.length)
        let m
        if (req.method === 'GET' && rest === '/projects/proj-1') return send(res, 200, { project: { id: 'proj-1' } })
        if (rest.startsWith('/projects/') && !rest.startsWith('/projects/proj-1')) return send(res, 404, {})
        if (req.method === 'GET' && rest === '/projects/proj-1/branches') return send(res, 200, { branches: state.branches })
        if (req.method === 'POST' && rest === '/projects/proj-1/branches') {
          const id = `br-${state.nextId++}`
          state.branches.push({ id, name: body.branch.name, default: false })
          state.passwords[id] = state.passwords['br-main']
          return send(res, 201, { branch: { id, name: body.branch.name }, operations: [{ id: 'op-make' }] })
        }
        if (req.method === 'GET' && (m = rest.match(/^\/projects\/proj-1\/operations\/(.+)$/))) return send(res, 200, { operation: { id: m[1], status: 'finished' } })
        if (req.method === 'GET' && (m = rest.match(/^\/projects\/proj-1\/branches\/([^/]+)\/databases$/))) return send(res, 200, { databases: [{ name: 'neondb', owner_name: 'neondb_owner' }] })
        if (req.method === 'GET' && rest === '/projects/proj-1/connection_uri') {
          const id = url.searchParams.get('branch_id')
          const pooled = url.searchParams.get('pooled') === 'true'
          return send(res, 200, { uri: `postgresql://neondb_owner:${state.passwords[id]}@ep-${id}${pooled ? '-pooler' : ''}.neon.test/neondb` })
        }
        if (req.method === 'POST' && (m = rest.match(/^\/projects\/proj-1\/branches\/([^/]+)\/roles\/neondb_owner\/reset_password$/))) {
          state.passwords[m[1]] = `own-${m[1]}`
          return send(res, 200, { role: { name: 'neondb_owner' }, operations: [{ id: 'op-reset' }] })
        }
        if (req.method === 'DELETE' && (m = rest.match(/^\/projects\/proj-1\/branches\/([^/]+)$/))) {
          state.branches = state.branches.filter((b) => b.id !== m[1])
          return send(res, 200, { branch: { id: m[1] } })
        }
        return send(res, 404, {})
      }
      if (p.startsWith('/vercel/')) {
        if (auth !== 'Bearer vercel-token') return send(res, 403, {})
        if (url.searchParams.get('teamId') !== 'team-1') return send(res, 403, {})
        const rest = p.slice('/vercel'.length)
        let m
        if (req.method === 'GET' && rest === '/v9/projects/prj-v/env') return send(res, 200, { envs: state.envs })
        if (req.method === 'POST' && rest === '/v10/projects/prj-v/env') {
          state.envs = state.envs.filter((e) => !(e.key === body.key && e.gitBranch === body.gitBranch))
          state.envs.push({ id: `env-${state.nextId++}`, ...body })
          return send(res, 201, { created: true })
        }
        if (req.method === 'GET' && rest === '/v9/projects/prj-v') return send(res, 200, { id: 'prj-v', name: 'app', link: { repoId: 42 } })
        if (req.method === 'POST' && rest === '/v13/deployments') {
          state.deployments.push(body)
          return send(res, 200, { id: 'dpl-1' })
        }
        if (req.method === 'DELETE' && (m = rest.match(/^\/v9\/projects\/prj-v\/env\/(.+)$/))) {
          state.envs = state.envs.filter((e) => e.id !== m[1])
          return send(res, 200, {})
        }
        return send(res, 404, {})
      }
      return send(res, 404, {})
    })
  })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, state, port: server.address().port })))
}

if (process.argv[1] && process.argv[1].endsWith('mock-server.mjs')) {
  const { port } = await startMock(Number(process.argv[2] || 8787))
  console.log(`mock listening on ${port}`)
}
