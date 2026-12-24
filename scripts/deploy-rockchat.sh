#!/usr/bin/env bash
# Deploy FDSO app to the LAN VM behind https://fdso.rockchat1.ru
# Usage: ./scripts/deploy-rockchat.sh
# Optional:
#   FDSO_DEPLOY_HOST=root@10.0.10.6
#   FDSO_DEPLOY_KEY=~/.ssh/fdso_deploy
#   SSHPASS='...'   # only if the deploy key is unavailable

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${FDSO_DEPLOY_HOST:-root@10.0.10.6}"
REMOTE_DIR="${FDSO_REMOTE_DIR:-/var/www/fdso}"
KEY="${FDSO_DEPLOY_KEY:-${HOME}/.ssh/fdso_deploy}"

SSH_OPTS=(-o ConnectTimeout=10)
USE_SSHPASS=0

if [[ -f "${KEY}" ]]; then
  SSH_OPTS+=(-i "${KEY}" -o IdentitiesOnly=yes)
elif [[ -n "${SSHPASS:-}" ]]; then
  command -v sshpass >/dev/null || { echo "Install sshpass first" >&2; exit 1; }
  USE_SSHPASS=1
else
  echo "Need SSH key ${KEY} or SSHPASS for ${HOST}" >&2
  exit 1
fi

ssh_cmd() {
  if [[ "${USE_SSHPASS}" -eq 1 ]]; then
    sshpass -e ssh "${SSH_OPTS[@]}" "$@"
  else
    ssh "${SSH_OPTS[@]}" "$@"
  fi
}

rsync_ssh() {
  local cmd="ssh"
  local opt
  for opt in "${SSH_OPTS[@]}"; do
    cmd+=" $(printf '%q' "${opt}")"
  done
  if [[ "${USE_SSHPASS}" -eq 1 ]]; then
    printf 'sshpass -e %s' "${cmd}"
  else
    printf '%s' "${cmd}"
  fi
}

RSYNC_RSH="$(rsync_ssh)"

echo "→ Sync to ${HOST}:${REMOTE_DIR}"
if ! rsync -az --delete \
  --exclude node_modules --exclude .git --exclude .cursor --exclude docs \
  --exclude images/uploads --exclude data --exclude .env \
  --exclude .netlify --exclude .vercel \
  -e "${RSYNC_RSH}" \
  "${ROOT}/" "${HOST}:${REMOTE_DIR}/"; then
  echo "→ rsync failed, fallback to tar"
  tar -C "${ROOT}" -cf - \
    --exclude=node_modules --exclude=.git --exclude=.cursor --exclude=docs \
    --exclude=images/uploads --exclude=data --exclude=.env \
    --exclude=.netlify --exclude=.vercel \
    . | ssh_cmd "${HOST}" "cd ${REMOTE_DIR} && tar -xf -"
fi

echo "→ npm install + restart fdso"
ssh_cmd "${HOST}" "cd ${REMOTE_DIR} && npm install --omit=dev && chown -R www-data:www-data ${REMOTE_DIR} && systemctl restart fdso && systemctl is-active fdso"

echo "Done: https://fdso.rockchat1.ru"
