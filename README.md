# neon-preview-branch-action

A Neon database branch for every git branch, with its own role password, written into your hosting env and removed when the branch is deleted.

On every push of a branch other than production, the action:

1. Makes the Neon branch `preview/<slug>` once, where the slug is the git branch in lowercase letters, digits and dashes (`Feature/Login_Page` becomes `preview/feature-login-page`), and waits for Neon to finish.
2. Gives that branch's role its own password. A new Neon branch keeps the passwords of the branch it was made from, so without this its address would also open production. The action resets the password on the preview branch only and waits for Neon's operations to finish.
3. Writes the branch's two addresses, `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct), into the hosting env for that git branch only (Vercel: target preview with `gitBranch`; Netlify: branch context).
4. Builds the branch again, since the hosting reads env when a build starts.

Pushes after the first change nothing unless an address is missing. When the git branch is deleted, the action removes both addresses from the hosting env and deletes the Neon branch.

It never changes the parent branch's password: only the preview branch's role gets a new one.

Ported from [cimiento](https://github.com/jmdarre-v/cimiento)'s preview database workflow.

## Usage

```yaml
name: preview database
on:
  push:
    branches-ignore: [main]
  delete:
permissions:
  contents: read
concurrency:
  group: preview-database-${{ github.event.ref || github.ref }}
jobs:
  branch:
    if: github.event_name == 'push' || github.event.ref_type == 'branch'
    runs-on: ubuntu-latest
    steps:
      - uses: jmdarre-v/neon-preview-branch-action@v0
        with:
          hosting: vercel
          neon-api-key: ${{ secrets.NEON_API_KEY }}
          neon-project-id: ${{ secrets.NEON_PROJECT_ID }}
          vercel-token: ${{ secrets.VERCEL_TOKEN }}
          vercel-project-id: ${{ secrets.VERCEL_PROJECT_ID }}
          vercel-team-id: ${{ secrets.VERCEL_TEAM_ID }}
```

For Netlify, set `hosting: netlify` and pass `netlify-auth-token` and `netlify-site-id` instead of the Vercel inputs.

Use a Neon API key scoped to the one project: it cannot delete the project, and the action checks it can reach it. The keys stay in GitHub Actions secrets; a preview only ever holds its own database address.

Without a hosting token the action still makes and deletes the Neon branch and gives a new branch its own password, but writes no address.

## Inputs

| Input | Required | Default | Meaning |
| --- | --- | --- | --- |
| `hosting` | yes | | `vercel` or `netlify` |
| `neon-api-key` | yes | | Neon API key, best scoped to the project |
| `neon-project-id` | yes | | Neon project; its default branch is production |
| `vercel-token` | no | | Vercel token; without it no address is written |
| `vercel-project-id` | no | | Vercel project id |
| `vercel-team-id` | no | | Vercel team id |
| `netlify-auth-token` | no | | Netlify token; without it no address is written |
| `netlify-site-id` | no | | Netlify site id |
| `event` | no | `github.event_name` | `push` or `delete` |
| `git-branch` | no | pushed branch, or the deleted ref on delete | git branch to act on |
| `git-sha` | no | `github.sha` | commit built again after the address is written |
| `ref-type` | no | `github.event.ref_type` | on delete, a `tag` does nothing |
| `neon-api-url` | no | `https://console.neon.tech/api/v2` | for tests |
| `vercel-api-url` | no | `https://api.vercel.com` | for tests |
| `netlify-api-url` | no | `https://api.netlify.com/api/v1` | for tests |

## Outputs

| Output | Meaning |
| --- | --- |
| `neon-branch` | `preview/<slug>` |
| `neon-branch-id` | Neon branch id (push) |
| `created` | `true` when this run made the branch (push) |
| `deleted` | `true` when this run deleted the branch (delete) |
| `database-url` | pooled address (push), masked in logs |
| `database-url-unpooled` | direct address (push), masked in logs |

The two addresses are passed to `::add-mask::` before they are written as outputs, so they print as `***`. The input tokens are masked too.

## Requirements

Node.js 18 or newer on the runner (GitHub-hosted runners have it) and bash.

## Development

```
node --test test/*.test.mjs
actionlint
shellcheck entrypoint.sh
```

The tests and CI run against a local stand-in for the Neon and Vercel APIs (`test/mock-server.mjs`); nothing calls the real services.

## License

MIT
