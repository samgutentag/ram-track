#!/bin/bash
DIR="$HOME/Developer/ram-track"
LOG="$DIR/ram-log.csv"
mkdir -p "$DIR"

if [ ! -f "$LOG" ]; then
  echo "timestamp,app_gb,wired_gb,compressed_gb,swap_used_gb,free_pct" > "$LOG"
fi

PAGE=$(/usr/sbin/sysctl -n hw.pagesize)
VM=$(/usr/bin/vm_stat)

# Pull page counts; default to 0 if a label isn't found on this macOS version
ANON=$(echo  "$VM" | awk '/Anonymous pages/              {gsub(/[.,]/,"",$NF); print $NF; exit}')
WIRED=$(echo "$VM" | awk '/Pages wired down/             {gsub(/[.,]/,"",$NF); print $NF; exit}')
COMP=$(echo  "$VM" | awk '/Pages occupied by compressor/ {gsub(/[.,]/,"",$NF); print $NF; exit}')

ANON=${ANON:-0}
WIRED=${WIRED:-0}
COMP=${COMP:-0}

# Convert pages to GB using awk (no bc dependency)
ANON_GB=$(awk  -v p="$ANON"  -v s="$PAGE" 'BEGIN {printf "%.2f", p*s/1073741824}')
WIRED_GB=$(awk -v p="$WIRED" -v s="$PAGE" 'BEGIN {printf "%.2f", p*s/1073741824}')
COMP_GB=$(awk  -v p="$COMP"  -v s="$PAGE" 'BEGIN {printf "%.2f", p*s/1073741824}')

SWAP_GB=$(/usr/sbin/sysctl -n vm.swapusage | awk '{
  for (i=1;i<=NF;i++) if ($i=="used") {sub(/M/,"",$(i+2)); printf "%.2f", $(i+2)/1024; exit}
}')
SWAP_GB=${SWAP_GB:-0.00}

FREE_PCT=$(/usr/bin/memory_pressure 2>/dev/null | awk '/free percentage/ {gsub(/%/,"",$NF); print $NF; exit}')
FREE_PCT=${FREE_PCT:-0}

echo "$(date -u +%FT%TZ),$ANON_GB,$WIRED_GB,$COMP_GB,$SWAP_GB,$FREE_PCT" >> "$LOG"