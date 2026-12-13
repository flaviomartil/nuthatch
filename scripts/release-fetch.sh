#!/usr/bin/env bash
# E6: our own release downloads, told apart from strangers'. GitHub's per-asset `download_count`
# cannot be split by user-agent and we run no server of our own, so every fetch of a nuthatch
# release asset by our CI or workers goes through here: it runs `gh release download` with the
# given arguments and appends one line per asset to a ledger. scripts/release-downloads.sh
# subtracts that ledger from the GitHub counters.
#
#   scripts/release-fetch.sh <role> <gh release download args...>
#   NUTHATCH_INTERNAL_LEDGER=~/orchestra/leads/release-internal.tsv scripts/release-fetch.sh ci v5.18.0 -R org/repo -p 'nuthatch-*.tar.gz'
#
# The ledger is local to the caller and never leaves the machine. Unset, nothing is written and the
# fetch is still labelled in the log. Ledger line: <UTC date>\t<role>\t<tag>\t<asset or pattern>.
set -euo pipefail

if [ $# -lt 2 ]; then
  echo "usage: $0 <role> <tag> [gh release download args...]" >&2
  exit 2
fi
role=$1 tag=$2
shift 2

args=("$@")
what=()
i=0
while [ $i -lt ${#args[@]} ]; do
  case ${args[$i]} in
    -p | --pattern) what+=("${args[$((i + 1))]:-}"); i=$((i + 1)) ;;
  esac
  i=$((i + 1))
done
[ ${#what[@]} -gt 0 ] || what=("*")

gh release download "$tag" "${args[@]}"

echo "release-fetch: role=$role tag=$tag assets=${what[*]}" >&2
if [ -n "${NUTHATCH_INTERNAL_LEDGER:-}" ]; then
  mkdir -p "$(dirname "$NUTHATCH_INTERNAL_LEDGER")"
  for w in "${what[@]}"; do
    printf '%s\t%s\t%s\t%s\n' "$(date -u +%F)" "$role" "$tag" "$w" >>"$NUTHATCH_INTERNAL_LEDGER"
  done
fi
