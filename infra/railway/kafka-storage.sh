#!/usr/bin/env bash
# Read-only preflight. Never delete, move, repair or format broker storage here.
kafka_storage_path() (
  set -euo pipefail
  local root="$1" cluster="$2" node="$3" selected unexpected first
  local managed="$root/broker-data"
  refuse() { echo "Kafka storage: $*; refusing to format or move data" >&2; return 1; }
  real_directory() { [[ -d "$1" && ! -L "$1" && -r "$1" && -x "$1" ]]; }
  exists() { [[ -e "$1" || -L "$1" ]]; }
  empty_directory() {
    real_directory "$1" || return 1
    if ! first=$(find "$1" -mindepth 1 -maxdepth 1 -print -quit); then return 1; fi
    [[ -z "$first" ]]
  }
  identity_matches() {
    local meta="$1/meta.properties"
    [[ -f "$meta" && ! -L "$meta" && -r "$meta" ]] || return 1
    # Accept only canonical KRaft identity fields written by Kafka. Duplicate,
    # missing or nonmatching values fail closed rather than guessing a layout.
    awk -F= -v cluster="$cluster" -v node="$node" '
      { sub(/\r$/, "") }
      /^[#!]/ || /^[[:space:]]*$/ { next }
      !/^(cluster\.id|node\.id|version|directory\.id)=/ { bad=1 }
      /^cluster\.id=/ { clusters++; if ($0 != "cluster.id=" cluster) bad=1 }
      /^node\.id=/ { nodes++; if ($0 != "node.id=" node) bad=1 }
      /^version=/ { versions++; if ($0 != "version=1") bad=1 }
      /^directory\.id=/ {
        directories++; value=substr($0,14)
        if (length(value)!=22 || value ~ /[^A-Za-z0-9_-]/) bad=1
      }
      END { exit !(clusters==1 && nodes==1 && versions==1 && directories<=1 && !bad) }
    ' "$meta"
  }

  if ! real_directory "$root"; then refuse 'mount root is not a readable real directory'; return 1; fi
  if exists "$root/meta.properties"; then
    if ! identity_matches "$root"; then refuse 'legacy identity is malformed or differs from CLUSTER_ID/node.id'; return 1; fi
    # An initialized root must never be silently replaced by the managed layout.
    if exists "$managed" || exists "$root/lost+found"; then
      refuse 'legacy root conflicts with another storage/filesystem directory'; return 1
    fi
    printf '%s\n' "$root"
    return
  fi

  # Only these two directory names are recognized outside a new broker's data.
  # Check find's exit status: permission/I/O failures must not look like emptiness.
  if ! unexpected=$(find "$root" -mindepth 1 -maxdepth 1 ! -name lost+found ! -name broker-data -print -quit); then
    refuse 'cannot inspect mount root'; return 1
  fi
  if [[ -n "$unexpected" ]]; then refuse 'nonempty mount has no root identity metadata and contains unknown entries'; return 1; fi
  if exists "$root/lost+found" && ! empty_directory "$root/lost+found"; then
    refuse 'lost+found is not an empty real directory'; return 1
  fi
  selected="$managed"
  if exists "$managed"; then
    if ! real_directory "$managed"; then refuse 'broker-data is not a readable real directory'; return 1; fi
    if exists "$managed/meta.properties"; then
      if ! identity_matches "$managed"; then refuse 'managed identity is malformed or differs from CLUSTER_ID/node.id'; return 1; fi
    elif ! empty_directory "$managed"; then
      refuse 'nonempty broker-data has no identity metadata'; return 1
    fi
  fi
  # An empty mount, empty lost+found, and/or empty broker-data cannot conceal
  # existing records. Kafka data stays away from filesystem-owned directories.
  printf '%s\n' "$selected"
)
