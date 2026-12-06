#!/usr/bin/env bash
# Push evidence JSON written by settle.ts to the `evidence` branch so the app can
# fetch it from raw.githubusercontent.com and anyone can recompute the on-chain hash.
set -euo pipefail
cd "$(dirname "$0")/.."
shopt -s nullglob
files=(data/evidence/*.json)
if [ ${#files[@]} -eq 0 ]; then
  echo "No evidence files to publish."
  exit 0
fi

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"

root="$(pwd)"
workdir="$(mktemp -d)"
if git ls-remote --exit-code --heads origin evidence >/dev/null 2>&1; then
  git fetch origin evidence
  git worktree add "$workdir" -B evidence origin/evidence
else
  git worktree add --orphan -b evidence "$workdir"
fi
cp "${files[@]}" "$workdir"/
cd "$workdir"
# This branch holds data only. The Vercel project's root directory is apps/api, which does not
# exist here, so every push used to produce an errored preview deployment. A vercel.json at the
# project's root directory that disables git deployments (and skips the build as a second line of
# defence) makes Vercel ignore pushes to this branch.
mkdir -p apps/api
cat > apps/api/vercel.json <<'JSON'
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "git": { "deploymentEnabled": false },
  "ignoreCommand": "exit 0"
}
JSON
cp apps/api/vercel.json vercel.json
git add -A
if git diff --cached --quiet; then
  echo "Evidence branch already up to date."
else
  git commit -m "Settlement evidence snapshots"
  git push origin evidence
fi
cd "$root"
git worktree remove --force "$workdir" || true
