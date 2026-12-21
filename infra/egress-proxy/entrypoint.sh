#!/bin/sh
set -eu

ALLOWLIST_FILE="/etc/squid/dynamic/allowed-domains.txt"
INTERNAL_HOSTS_FILE="/etc/squid/internal-hosts.txt"
POLL_INTERVAL="${EGRESS_WATCH_INTERVAL:-3}"

# Hosts that may resolve to private (RFC1918) addresses. Set only by the server operator
# (EGRESS_INTERNAL_HOSTS, comma separated). Exact FQDNs only: wildcards, IP addresses,
# single-label names and localhost are skipped. A bad entry never stops the proxy.
: > "${INTERNAL_HOSTS_FILE}"
printf '%s\n' "${EGRESS_INTERNAL_HOSTS:-}" \
  | tr ',' '\n' \
  | tr 'A-Z' 'a-z' \
  | tr -d ' \t\r' \
  | sort -u \
  | while IFS= read -r host; do
      [ -n "${host}" ] || continue
      if printf '%s' "${host}" | grep -Eq '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$' \
        && [ "${host##*.}" != "localhost" ]; then
        echo "${host}" >> "${INTERNAL_HOSTS_FILE}"
        echo "[egress-proxy] Internal host allowed: ${host}"
      else
        echo "[egress-proxy] Warning: ignoring invalid EGRESS_INTERNAL_HOSTS entry: ${host}" >&2
      fi
    done
# Squid needs a non-empty ACL file; ".invalid" is reserved and never resolves
[ -s "${INTERNAL_HOSTS_FILE}" ] || echo "none.invalid" > "${INTERNAL_HOSTS_FILE}"
chmod 644 "${INTERNAL_HOSTS_FILE}"

echo "[egress-proxy] Waiting for ${ALLOWLIST_FILE}..."
waited=0
while [ ! -s "${ALLOWLIST_FILE}" ]; do
  if [ "${waited}" -ge 60 ]; then
    echo "[egress-proxy] Timed out waiting for ${ALLOWLIST_FILE}" >&2
    exit 1
  fi
  sleep 1
  waited=$((waited + 1))
done

last_hash="$(sha256sum "${ALLOWLIST_FILE}" | awk '{print $1}')"
echo "[egress-proxy] Loaded initial allowlist (sha256=${last_hash})"

# A PID file left by an unclean stop survives a container restart and makes Squid
# exit with "Squid is already running". No Squid runs yet at this point, so remove it.
rm -f /run/squid.pid

# Clean up stale PID file left behind after an unclean container restart
rm -f /run/squid.pid

# Run Squid as a child process (PID > 1) so `squid -k reconfigure` accepts its PID file
squid -NYCd 1 &
SQUID_PID=$!

# Background watcher: reload Squid whenever allowed-domains.txt changes
(
  while true; do
    sleep "${POLL_INTERVAL}"
    if [ ! -s "${ALLOWLIST_FILE}" ]; then
      continue
    fi
    current_hash="$(sha256sum "${ALLOWLIST_FILE}" | awk '{print $1}')"
    if [ "${current_hash}" != "${last_hash}" ]; then
      echo "[egress-proxy] Detected allowlist change (sha256=${current_hash}), validating config..."
      if squid -k parse >/dev/null 2>&1; then
        if squid -k reconfigure; then
          echo "[egress-proxy] Squid reconfigured successfully"
          last_hash="${current_hash}"
        else
          echo "[egress-proxy] Warning: squid -k reconfigure failed" >&2
        fi
      else
        echo "[egress-proxy] Warning: squid -k parse failed; skipping reload" >&2
      fi
    fi
  done
) &
WATCHER_PID=$!

trap 'kill "${WATCHER_PID}" 2>/dev/null || true; kill -TERM "${SQUID_PID}" 2>/dev/null || true; wait "${SQUID_PID}" 2>/dev/null || true; exit 0' INT TERM

wait "${SQUID_PID}"
