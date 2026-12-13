#!/usr/bin/env bash
set -euo pipefail

for name in NEON_API_KEY VERCEL_TOKEN NETLIFY_AUTH_TOKEN; do
  if [ -n "${!name:-}" ]; then
    echo "::add-mask::${!name}"
  fi
done

if [ "${EVENT:-}" = "delete" ] && [ "${REF_TYPE:-branch}" != "branch" ]; then
  echo "The deleted ref is a ${REF_TYPE}, not a branch: nothing to do."
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "::error::Node.js 18 or newer is needed on the runner."
  exit 1
fi

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
exec node "$script_dir/src/main.mjs"
