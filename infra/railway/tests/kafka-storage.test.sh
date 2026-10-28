#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/../kafka-storage.sh"
suite=$(mktemp -d)
cluster=MkU3OEVBNTcwNTJENDM2Qk
count=0
fresh() { root=$(mktemp -d "$suite/case.XXXXXX"); }
metadata() {
  printf 'version=1\ncluster.id=%s\nnode.id=1\ndirectory.id=QF7P-4ZHSqa95SXcmo3CZA\n' "$cluster" > "$1/meta.properties"
}
snapshot() {
  command find "$root" -exec stat -c '%F %a %u:%g %n' {} \; | sort
  command find "$root" -type f -exec sha256sum {} \; | sort
}
check() {
  local label="$1" expected="$2" before after selected
  before=$(snapshot)
  if selected=$(kafka_storage_path "$root" "$cluster" 1 2> "$suite/error"); then
    if [[ "$expected" == refused || "$selected" != "$expected" ]]; then
      echo "FAIL $label: selected unexpected storage" >&2; exit 1
    fi
  elif [[ "$expected" != refused ]]; then
    cat "$suite/error" >&2; echo "FAIL $label: unexpectedly refused" >&2; exit 1
  fi
  after=$(snapshot)
  if [[ "$before" != "$after" ]]; then echo "FAIL $label: preflight changed storage" >&2; exit 1; fi
  ((count+=1))
  echo "ok $count - $label (storage unchanged)"
}

fresh; check 'empty mount' "$root/broker-data"
fresh; mkdir "$root/lost+found"; check 'only empty filesystem metadata' "$root/broker-data"
fresh; mkdir "$root/broker-data"; check 'empty managed directory after interrupted first start' "$root/broker-data"
fresh; mkdir "$root/lost+found" "$root/broker-data"; check 'both known empty directories' "$root/broker-data"

fresh; metadata "$root"; mkdir "$root/orders-0" "$root/__cluster_metadata-0"
printf 'existing records' > "$root/orders-0/00000000000000000000.log"
check 'initialized legacy layout and records remain in place' "$root"

fresh; mkdir "$root/broker-data" "$root/lost+found"; metadata "$root/broker-data"
mkdir "$root/broker-data/orders-0"; printf 'existing records' > "$root/broker-data/orders-0/00000000000000000000.log"
check 'initialized managed layout with filesystem metadata' "$root/broker-data"

fresh; metadata "$root"; printf 'cluster.id=another-cluster\n' >> "$root/meta.properties"; check 'duplicate cluster identity' refused
fresh; metadata "$root"; sed -i 's/node.id=1/node.id=2/' "$root/meta.properties"; check 'legacy node mismatch' refused
fresh; metadata "$root"; sed -i "s/$cluster/another-cluster/" "$root/meta.properties"; check 'legacy cluster mismatch' refused
fresh; mkdir "$root/broker-data"; metadata "$root/broker-data"; sed -i "s/$cluster/another-cluster/" "$root/broker-data/meta.properties"; check 'managed cluster mismatch' refused
fresh; mkdir "$root/broker-data"; metadata "$root/broker-data"; sed -i 's/node.id=1/node.id=2/' "$root/broker-data/meta.properties"; check 'managed node mismatch' refused
fresh; printf 'version=1\n' > "$root/meta.properties"; check 'incomplete identity' refused
fresh; metadata "$root"; printf 'cluster.id : contradictory\n' >> "$root/meta.properties"; check 'noncanonical contradictory identity' refused
fresh; metadata "$root"; sed -i 's/version=1/version=0/' "$root/meta.properties"; check 'non-KRaft identity version' refused
fresh; metadata "$root"; printf 'directory.id=QF7P-4ZHSqa95SXcmo3CZA\n' >> "$root/meta.properties"; check 'duplicate directory identity' refused
fresh; metadata "$root"; sed -i 's/directory.id=.*/directory.id=invalid/' "$root/meta.properties"; check 'malformed directory identity' refused

fresh; mkdir "$root/orders-0"; printf 'records' > "$root/orders-0/00000000000000000000.log"; check 'topic records without root identity' refused
fresh; mkdir "$root/__cluster_metadata-0"; check 'KRaft directory without identity' refused
fresh; touch "$root/.lock"; check 'hidden unknown file' refused
fresh; mkdir "$root/unknown"; check 'unknown empty directory' refused
fresh; mkdir "$root/broker-data"; touch "$root/broker-data/bootstrap.checkpoint"; check 'partial initialization without identity' refused
fresh; mkdir "$root/lost+found"; printf 'recovered records' > "$root/lost+found/recovered"; check 'populated filesystem recovery directory' refused
fresh; touch "$root/lost+found"; check 'filesystem metadata name is a regular file' refused
fresh; mkdir "$suite/empty-target"; ln -s "$suite/empty-target" "$root/lost+found"; check 'symlink pretending to be filesystem metadata' refused
fresh; ln -s "$suite/empty-target" "$root/broker-data"; check 'managed directory symlink' refused
fresh; touch "$root/broker-data"; check 'managed directory name is a regular file' refused
fresh; metadata "$root"; mv "$root/meta.properties" "$suite/identity"; ln -s "$suite/identity" "$root/meta.properties"; check 'legacy metadata symlink' refused
fresh; mkdir "$root/broker-data"; ln -s "$suite/identity" "$root/broker-data/meta.properties"; check 'managed metadata symlink' refused
fresh; metadata "$root"; mkdir "$root/broker-data"; metadata "$root/broker-data"; check 'both layouts initialized' refused
fresh; metadata "$root"; mkdir "$root/lost+found"; check 'legacy data mixed with filesystem directory needs review' refused
fresh; mkdir "$root/broker-data" "$root/old-topic-0"; metadata "$root/broker-data"; check 'managed identity must not hide legacy records' refused
fresh; find() { return 1; }; check 'inspection I/O failure' refused; unset -f find

echo "1..$count"
