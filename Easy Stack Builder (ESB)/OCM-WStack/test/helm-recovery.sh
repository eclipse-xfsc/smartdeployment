#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
source "$root/deployment/recovery.sh"
operation=0123456789abcdef0123456789abcdef
other=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
[[ $(helm_recovery_delay 100 1800 120 "$operation" '') == 1810 ]]
[[ $(helm_recovery_delay 100 1800 120 "$operation" "$other") == 1810 ]]
[[ $(helm_recovery_delay 100 1800 120 '' '') == 1810 ]]
[[ $(helm_recovery_delay 100 1800 120 "$operation" "$operation") == 0 ]]
[[ $(helm_recovery_delay 100 1800 2000 "$operation" '') == 0 ]]
printf 'PASS: only a reaped matching operation skips the pending Helm timeout\n'
