#!/usr/bin/env bash
# The unchanged tree's three suites, what they leave behind, then each wrong version (mutate.py) against the case that must fail.
# From the root of a checkout with its install: bash <this folder>/run.sh [check]. `check` reads files only.
set -uo pipefail
O=$(cd "$(dirname "$0")" && pwd)
SUITES=(tests/run-container.test.ts tests/prepared-data.test.ts tests/kept-copies.test.ts)
# Where the change travels as a patch, it lies beside this file.
if [ "${1:-}" != check ] && [ -f "$O/tree.patch" ]; then git apply --index "$O/tree.patch" || { echo "OWED the patch does not apply"; exit 1; }; fi
python3 "$O/mutate.py" check || { echo "OWED a wrong version no longer applies"; exit 1; }
for f in "${SUITES[@]}"; do [ -f "$f" ] || { echo "OWED no such file: $f"; exit 1; }; done
[ "${1:-}" = check ] && exit 0
OUT=${RUNNER_TEMP:-/tmp}/owed-socket-path; rm -rf "$OUT"; mkdir -p "$OUT"
# The Node case of the prepared data runs the built module.
grep -q 'TMPDIR' dist/run-container.js || echo "OWED WRONG dist/ is not built from this source"
folders() { find /tmp -mindepth 1 -maxdepth 1 -name 'run-container[-.]*' | sort; }
folders >"$OUT/before"
for f in "${SUITES[@]}"; do
  k=$(basename "$f" .test.ts)
  timeout -k 10 1500 bun test --timeout 120000 "$f" >"$OUT/$k.log" 2>&1 </dev/null; code=$?
  echo "OWED clean $k $([ $code = 0 ] && echo RIGHT || echo WRONG) exit $code"
  tail -n 8 "$OUT/$k.log" | sed 's/^/OWED-CLEAN /'
  [ $code = 0 ] || tail -n 200 "$OUT/$k.log" | sed 's/^/OWED-LOG /'
done
left=$(comm -13 "$OUT/before" <(folders)); n=$(docker ps --all --quiet --filter name=^run-container- | wc -l)
echo "OWED left $([ -z "$left" ] && [ "$n" = 0 ] && echo RIGHT || echo WRONG) after the clean suites: $n containers, folders in /tmp: ${left:-none}"
python3 "$O/mutate.py" run
exit 0
