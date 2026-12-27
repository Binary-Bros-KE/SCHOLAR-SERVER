#!/usr/bin/env bash
# Continuous deployment on the VPS: cron runs this every minute. When origin/main has moved, the
# new commit is tested in a separate checkout first (unit tests and syntax check); only if that
# passes is the running copy updated, its packages installed and PM2 reloaded. If the API then
# fails its /ready check, the previous commit is put back. A commit that fails is not retried
# until a newer one is pushed. Log: ~/logs/school-desk-deploy.log
set -uo pipefail
APP="$HOME/apps/school-desk-server"
CHECK="$HOME/apps/.school-desk-check"
FAILED="$HOME/apps/.school-desk-deploy-failed"
LOG="$HOME/logs/school-desk-deploy.log"
export PATH="$HOME/opt/node-24/bin:/usr/bin:/bin"
mkdir -p "$HOME/logs"
exec 9>"/tmp/school-desk-deploy.lock"
flock -n 9 || exit 0
log() { echo "$(date -u '+%Y-%m-%d %H:%M:%S') $*" >>"$LOG"; }

cd "$APP" || exit 1
git fetch -q origin main || { log "fetch failed"; exit 1; }
current=$(git rev-parse HEAD)
target=$(git rev-parse origin/main)
[ "$current" = "$target" ] && exit 0
[ -f "$FAILED" ] && [ "$(cat "$FAILED")" = "$target" ] && exit 0
subject=$(git log -1 --format=%s "$target")
log "deploying ${target:0:7} \"$subject\" (running ${current:0:7})"

# 1. Test the new commit without touching the running copy.
rm -rf "$CHECK"
if ! { git worktree prune && git worktree add -q --detach "$CHECK" "$target"; } >>"$LOG" 2>&1 ||
  ! (cd "$CHECK" && npm ci --no-audit --no-fund --silent && npm test && npm run check) >>"$LOG" 2>&1; then
  log "FAILED tests for ${target:0:7}; still running ${current:0:7}"
  echo "$target" >"$FAILED"
  git worktree remove --force "$CHECK" >/dev/null 2>&1
  exit 1
fi
git worktree remove --force "$CHECK" >/dev/null 2>&1

# 2. Switch, install and reload. Migrations run as the API starts.
ready() {
  for _ in $(seq 1 30); do
    curl -fsS http://127.0.0.1:3150/ready >/dev/null 2>&1 && return 0
    sleep 2
  done
  return 1
}
if git merge -q --ff-only "$target" >>"$LOG" 2>&1 &&
  npm ci --omit=dev --no-audit --no-fund --silent >>"$LOG" 2>&1 &&
  pm2 reload school-desk-api >>"$LOG" 2>&1 && ready; then
  rm -f "$FAILED"
  log "live ${target:0:7}"
  exit 0
fi

# 3. Put the previous commit back. A migration the new commit already applied stays applied;
# if the old code then refuses to start, the log says so and a fixed commit must be pushed.
log "FAILED to start ${target:0:7}; rolling back to ${current:0:7}"
echo "$target" >"$FAILED"
git reset -q --hard "$current" &&
  npm ci --omit=dev --no-audit --no-fund --silent >>"$LOG" 2>&1 &&
  pm2 reload school-desk-api >>"$LOG" 2>&1 && ready && log "rolled back, running ${current:0:7}" ||
  log "ROLLBACK FAILED: the API is not ready; check pm2 logs school-desk-api"
exit 1
