#!/usr/bin/env bash
# E6: a daily count of release downloads that are not ours, for Growth. Run once a day (cron).
#
#   scripts/release-downloads.sh [repo]           # default nuthatch-org/nuthatch
#
# Env: NUTHATCH_DOWNLOADS_DIR  where state and the report live (default ~/orchestra/leads/release-downloads)
#      NUTHATCH_INTERNAL_LEDGER the ledger scripts/release-fetch.sh writes (default $DIR/internal.tsv)
#
# GitHub reports a running total per asset, so one run snapshots the total (all releases, binary
# tarballs only: `nuthatch-*.tar.gz`, not the .sha256 sidecars), and the day's figure is the change
# since the previous snapshot. Our own fetches that day, from the ledger, are subtracted.
# Output, one line a day appended to $DIR/report.tsv (read it with `column -t`):
#   date  total_delta  ours  others
# `others` is an upper bound on strangers: fetches by our CI that never went through
# release-fetch.sh land in it. Never negative; a clamp is marked with `*`.
set -euo pipefail

repo=${1:-nuthatch-org/nuthatch}
dir=${NUTHATCH_DOWNLOADS_DIR:-$HOME/orchestra/leads/release-downloads}
ledger=${NUTHATCH_INTERNAL_LEDGER:-$dir/internal.tsv}
mkdir -p "$dir"
today=$(date -u +%F)

total=$(gh api --paginate "repos/$repo/releases?per_page=100" \
  --jq '.[].assets[] | select(.name | test("^nuthatch-.*\\.tar\\.gz$")) | .download_count' |
  awk '{s += $1} END {print s + 0}')

state=$dir/last-total
if [ ! -f "$state" ]; then
  echo "$total" >"$state"
  echo "first snapshot: total=$total; the first report is tomorrow" >&2
  exit 0
fi
prev=$(cat "$state")
delta=$((total - prev))
ours=0
if [ -f "$ledger" ]; then
  ours=$(awk -F'\t' -v d="$today" '$1 == d && ($4 ~ /\.tar\.gz$/ || $4 == "*")' "$ledger" | wc -l | tr -d ' ')
fi
others=$((delta - ours))
mark=
if [ "$others" -lt 0 ]; then others=0 mark='*'; fi

[ -f "$dir/report.tsv" ] || printf 'date\ttotal_delta\tours\tothers\n' >"$dir/report.tsv"
printf '%s\t%s\t%s\t%s%s\n' "$today" "$delta" "$ours" "$others" "$mark" >>"$dir/report.tsv"
echo "$total" >"$state"
tail -1 "$dir/report.tsv"
