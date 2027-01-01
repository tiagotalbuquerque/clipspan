#!/usr/bin/env bash
# Operator only: run from repo root as UID 1000 with authorized local Docker.
set -euo pipefail
package=${CLIPSPAN_TEST_PACKAGE:?Specify the candidate archive}
digest=${CLIPSPAN_SHA256:?Specify the reviewed archive SHA-256}
[[ $package == .qa-local/rc5/paperclip-plugin-clipspan-0.3.0-rc.5.tgz ]]
[[ $digest == 861cf7e317b928cf57a51a6de2ac73b8d3638bf3d752c47ff19e7610b16b51ea ]]
log=${package%/*}/docker.log
printf '%s  %s\n' "$digest" "$package" | sha256sum -c -
if [[ $# == 1 && $1 == --verify-package ]]; then exit 0; fi
[[ $# == 0 ]]
: "${CLIPSPAN_IMAGE:?Set immutable local Paperclip image ID (sha256:...)}"
[[ $CLIPSPAN_IMAGE =~ ^sha256:[a-f0-9]{64}$ && $(id -u) == 1000 ]]
[[ $(node -p 'process.versions.node.split(".")[0]') == 24 ]]
[[ $(docker context show) == default && -z ${DOCKER_HOST:-} ]]
[[ $(docker image inspect --format '{{.Id}}' "$CLIPSPAN_IMAGE") == "$CLIPSPAN_IMAGE" ]]
(( $(awk '/MemAvailable/{print $2}' /proc/meminfo) > 4718592 ))
(( $(df -Pk . | awk 'NR==2{print $4}') > 2097152 ))
exec 9>.qa-local/check-docker.lock
flock -n 9
systemd-run --user --wait --pipe --collect --working-directory="$PWD" \
  -p MemoryHigh=3150M -p MemoryMax=3300M -p MemorySwapMax=128M -p RuntimeMaxSec=245 \
  --setenv=PATH="$PATH" --setenv=HERMES_PYTHON="$(which python)" --setenv=CLIPSPAN_IMAGE="$CLIPSPAN_IMAGE" \
  --setenv=CLIPSPAN_TEST_PACKAGE="$package" \
  "$(which node)" --max-old-space-size=512 integration/paperclip.mjs --standard --codex --docker-worker 2>&1 |
  awk '/^PASS|^Finished|^Memory peak/{print} /^FAIL/{print "FAIL isolated integration"}' | tee "$log"
[[ $(grep -c '^PASS' "$log") == 17 ]]
grep -q '^PASS authorized profile created and selected' "$log"
grep -q '^PASS creation cancelled' "$log"
grep -q 'codex_local external unchanged' "$log"
