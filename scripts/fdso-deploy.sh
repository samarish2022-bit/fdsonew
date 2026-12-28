#!/usr/bin/env bash
# Deploy the FDSO site from the Gitea repository.
# The server keeps its own mirror, publishes code files only, restarts the
# service and rolls back when the site does not answer afterwards.
#
# Usage (as root on the app VM):
#   fdso-deploy            deploy the configured branch if it has a new commit
#   fdso-deploy --force    redeploy the current commit
#   fdso-deploy --status   show the deployed commit and the branch head
#
# Configuration: /etc/fdso-deploy.conf

set -euo pipefail

CONF=/etc/fdso-deploy.conf
# shellcheck source=/dev/null
[[ -f "$CONF" ]] && . "$CONF"

REPO_URL="${REPO_URL:-https://git.rockchat1.ru/beastenok/FDSO.git}"
BRANCH="${BRANCH:-main}"
APP_DIR="${APP_DIR:-/var/www/fdso}"
STATE_DIR="${STATE_DIR:-/var/lib/fdso-deploy}"
BACKUP_ROOT="${BACKUP_ROOT:-/var/backups}"
KEEP_BACKUPS="${KEEP_BACKUPS:-10}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/}"
SERVICE="${SERVICE:-fdso}"
APP_USER="${APP_USER:-www-data}"
# Runtime data stays on the server and is never taken from git.
KEEP=(data images/uploads .env node_modules)

MIRROR="$STATE_DIR/repo.git"
RELEASES="$STATE_DIR/releases"
DEPLOYED="$STATE_DIR/deployed"
LOG="$STATE_DIR/deploy.log"

mkdir -p "$STATE_DIR" "$RELEASES"
exec 9>"$STATE_DIR/lock"
flock -w 300 9

log() {
  local line
  line="$(date '+%F %T') $*"
  echo "$line"
  echo "$line" >>"$LOG"
}

export GIT_TERMINAL_PROMPT=0
if [[ -n "${GIT_TOKEN_FILE:-}" && -r "${GIT_TOKEN_FILE:-}" ]]; then
  export GIT_CONFIG_COUNT=1
  export GIT_CONFIG_KEY_0=http.extraHeader
  GIT_CONFIG_VALUE_0="Authorization: token $(tr -d '\r\n' <"$GIT_TOKEN_FILE")"
  export GIT_CONFIG_VALUE_0
fi

if [[ ! -d "$MIRROR" ]]; then
  git init -q --bare "$MIRROR"
fi

remote_sha() {
  git ls-remote "$REPO_URL" "refs/heads/$BRANCH" | awk '{print $1}'
}

deployed_sha() {
  [[ -f "$DEPLOYED" ]] && awk '{print $1}' "$DEPLOYED" || true
}

MODE="${1:-}"

if [[ "$MODE" == "--status" ]]; then
  echo "branch:   $BRANCH"
  echo "deployed: $(deployed_sha)"
  echo "remote:   $(remote_sha)"
  exit 0
fi

NEW_SHA="$(remote_sha)"
if [[ -z "$NEW_SHA" ]]; then
  log "ERROR: branch $BRANCH not found in $REPO_URL"
  exit 1
fi
OLD_SHA="$(deployed_sha)"
if [[ "$NEW_SHA" == "$OLD_SHA" && "$MODE" != "--force" ]]; then
  exit 0
fi

git -C "$MIRROR" fetch -q --force "$REPO_URL" "+refs/heads/$BRANCH:refs/heads/$BRANCH"
REL="$RELEASES/$NEW_SHA"
rm -rf "$REL"
mkdir -p "$REL"
git -C "$MIRROR" archive "$NEW_SHA" | tar -x -C "$REL"

if [[ -f "$APP_DIR/package.json" ]] && ! cmp -s "$REL/package.json" "$APP_DIR/package.json"; then
  if [[ ! -f "$APP_DIR/package-lock.json" || ! -f "$REL/package-lock.json" ]] || ! cmp -s "$REL/package-lock.json" "$APP_DIR/package-lock.json"; then
    log "Dependencies changed, running npm install"
    (cd "$REL" && npm install --omit=dev --no-audit --no-fund --silent)
    rm -rf "$APP_DIR/node_modules.new"
    mv "$REL/node_modules" "$APP_DIR/node_modules.new"
  fi
fi

BACKUP="$BACKUP_ROOT/fdso-deploy-$(date +%Y%m%d-%H%M%S)-${NEW_SHA:0:7}"
mkdir -p "$BACKUP"
rsync -a --exclude node_modules "$APP_DIR/" "$BACKUP/code/"
[[ -d "$APP_DIR/node_modules" ]] && cp -al "$APP_DIR/node_modules" "$BACKUP/node_modules" || true
echo "$OLD_SHA" >"$BACKUP/previous-sha"

publish() {
  local src="$1"
  local args=(-a --delete --chown="$APP_USER:$APP_USER")
  local k
  for k in "${KEEP[@]}"; do args+=(--exclude "/$k"); done
  rsync "${args[@]}" "$src/" "$APP_DIR/"
}

restart_and_check() {
  systemctl restart "$SERVICE"
  local i
  for i in $(seq 1 30); do
    if curl -fs -o /dev/null --max-time 3 "$HEALTH_URL"; then return 0; fi
    sleep 1
  done
  return 1
}

log "Deploying $BRANCH ${NEW_SHA:0:7} (previous ${OLD_SHA:0:7})"
publish "$REL"
if [[ -d "$APP_DIR/node_modules.new" ]]; then
  rm -rf "$APP_DIR/node_modules.old"
  [[ -d "$APP_DIR/node_modules" ]] && mv "$APP_DIR/node_modules" "$APP_DIR/node_modules.old"
  mv "$APP_DIR/node_modules.new" "$APP_DIR/node_modules"
fi

if restart_and_check; then
  echo "$NEW_SHA $BRANCH $(date -Iseconds)" >"$DEPLOYED"
  rm -rf "$APP_DIR/node_modules.old" "$REL"
  log "Deployed ${NEW_SHA:0:7}; backup $BACKUP"
  # Keep the newest backups only.
  ls -1dt "$BACKUP_ROOT"/fdso-deploy-* 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -rf
  exit 0
fi

log "ERROR: site did not answer after deploy, rolling back"
publish "$BACKUP/code"
if [[ -d "$BACKUP/node_modules" ]]; then
  rm -rf "$APP_DIR/node_modules"
  cp -al "$BACKUP/node_modules" "$APP_DIR/node_modules"
fi
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
if restart_and_check; then
  log "Rolled back to ${OLD_SHA:0:7}"
else
  log "ERROR: rollback did not restore the site, check: journalctl -u $SERVICE"
fi
rm -rf "$REL"
exit 1
