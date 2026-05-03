#!/bin/bash
DIR="$HOME/Developer/ram-track"
LOG="$DIR/ram-procs.csv"
mkdir -p "$DIR"

if [ ! -f "$LOG" ]; then
  echo "timestamp,rank,rss_gb,pct_mem,command" > "$LOG"
fi

TS=$(date -u +%FT%TZ)

/bin/ps -axm -o rss=,pmem=,comm= | /usr/bin/sort -rn -k1 | /usr/bin/head -15 | /usr/bin/awk -v ts="$TS" '
{
  rss_gb = $1 / 1024 / 1024
  pmem = $2
  cmd = ""
  for (i = 3; i <= NF; i++) cmd = cmd (i==3 ? "" : " ") $i
  gsub(/,/, ";", cmd)
  printf "%s,%d,%.2f,%.1f,\"%s\"\n", ts, NR, rss_gb, pmem, cmd
}' >> "$LOG"