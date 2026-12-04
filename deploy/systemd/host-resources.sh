#!/usr/bin/env bash
# Run as root on the runner host. Never run on a Vercel build worker.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run as root.' >&2; exit 1; }
cd "$(dirname "$0")"

# Never swapoff a live file just to resize it: that can itself trigger an OOM.
# Keep an existing /swapfile and add a dedicated file only if total swap is <4 GiB.
swap_bytes=$(swapon --show --bytes --noheadings --output SIZE | awk '{s+=$1} END {printf "%.0f", s}')
if (( swap_bytes < 4294967296 )); then
  swapfile=/syncbay.swap
  if [[ -e $swapfile || -L $swapfile ]]; then
    echo "$swapfile already exists; inspect it rather than overwriting it." >&2
    exit 1
  fi
  # Require 4 GiB for swap plus 2 GiB free after allocation. Swap is not a RAM/disk guarantee.
  free_kib=$(df -Pk / | awk 'NR==2 {print $4}')
  (( free_kib >= 6291456 )) || { echo 'Need at least 6 GiB free on / for swap.' >&2; exit 1; }
  (umask 077; dd if=/dev/zero of="$swapfile" bs=1M count=4096 status=none)
  chmod 600 "$swapfile"
  mkswap "$swapfile"
  swapon "$swapfile"
fi
if swapon --show --noheadings --output NAME | grep -Fxq /syncbay.swap; then
  grep -Eq '^/syncbay\.swap[[:space:]]' /etc/fstab || echo '/syncbay.swap none swap sw 0 0' >> /etc/fstab
fi
install -m 644 syncbay-build-cache-prune.service syncbay-build-cache-prune.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now syncbay-build-cache-prune.timer
