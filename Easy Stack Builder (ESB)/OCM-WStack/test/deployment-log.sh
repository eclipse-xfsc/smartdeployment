#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -Eeuo pipefail
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
TEST_ROOT=$(mktemp -d)
trap 'rm -rf -- "$TEST_ROOT"' EXIT
export WORKDIR="$TEST_ROOT/private" ESB_LOG_DIR="$TEST_ROOT/logs"
mkdir -p "$WORKDIR" "$ESB_LOG_DIR"
exec 3>/dev/null
source "$ROOT/deployment/common.sh"
canary='esb-secret-canary-1234'
run_capture "$WORKDIR/output" 5 bash -c 'printf "%s" "$1"; printf "%s" "$1" >&2' -- "$canary"
[[ $(cat "$WORKDIR/output") == "$canary" ]]
if grep -R -F "$canary" "$ESB_LOG_DIR"; then echo 'Secret leaked into persistent logs'; exit 1; fi
[[ $(find "$ESB_LOG_DIR" -type f -name stdout -o -name stderr -o -name command.txt | wc -l) == 0 ]]
status=0
run_capture "$WORKDIR/failed" 5 bash -c 'echo "Forbidden: $1" >&2; exit 7' -- "$canary" || status=$?
[[ $status == 7 ]]
grep -R -q 'access was denied' "$ESB_LOG_DIR"
if grep -R -F "$canary" "$ESB_LOG_DIR"; then echo 'Secret leaked into error logs'; exit 1; fi
log_shell_error 1 32 deploy.sh "echo $canary"
if grep -R -F "$canary" "$ESB_LOG_DIR"; then echo 'Secret leaked into shell-error logs'; exit 1; fi
echo 'PASS: raw output remains private; persistent logs contain diagnostics only'
