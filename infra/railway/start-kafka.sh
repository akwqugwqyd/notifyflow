#!/usr/bin/env bash
set -euo pipefail

: "${CLUSTER_ID:?Generate a cluster ID once and retain it with the Kafka volume}"
if [[ ! "$CLUSTER_ID" =~ ^[A-Za-z0-9_-]{22}$ ]]; then
  echo 'Invalid CLUSTER_ID' >&2
  exit 1
fi
private_host="${KAFKA_PRIVATE_HOST:-${RAILWAY_PRIVATE_DOMAIN:-}}"
if [[ ! "$private_host" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]]; then
  echo 'Set KAFKA_PRIVATE_HOST to the broker private DNS name' >&2
  exit 1
fi
if [[ -n "${RAILWAY_ENVIRONMENT_ID:-}" ]] && {
  [[ "$private_host" != *.railway.internal ]] ||
  [[ "${RAILWAY_VOLUME_MOUNT_PATH:-}" != /var/lib/kafka/data ]];
}; then
  echo 'Railway Kafka requires private DNS and a volume mounted at /var/lib/kafka/data' >&2
  exit 1
fi

export KAFKA_NODE_ID=1
export KAFKA_PROCESS_ROLES=broker,controller
export KAFKA_LISTENERS='BROKER://[::]:9092,CONTROLLER://[::]:9093'
export KAFKA_ADVERTISED_LISTENERS="BROKER://${private_host}:9092"
export KAFKA_LISTENER_SECURITY_PROTOCOL_MAP='BROKER:PLAINTEXT,CONTROLLER:PLAINTEXT'
export KAFKA_INTER_BROKER_LISTENER_NAME=BROKER
export KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER
export KAFKA_CONTROLLER_QUORUM_VOTERS="1@${private_host}:9093"
export KAFKA_LOG_DIRS=/var/lib/kafka/data
export KAFKA_METADATA_LOG_DIR=/var/lib/kafka/data
export KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1
export KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1
export KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1
export KAFKA_AUTO_CREATE_TOPICS_ENABLE=false
export KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0
export KAFKA_LOG_RETENTION_HOURS=168
export KAFKA_LOG_RETENTION_BYTES=536870912
export KAFKA_LOG_SEGMENT_BYTES=134217728
export KAFKA_HEAP_OPTS="${KAFKA_HEAP_OPTS:--Xms256m -Xmx512m}"

mkdir -p "$KAFKA_LOG_DIRS"
if [[ -f "$KAFKA_LOG_DIRS/meta.properties" ]]; then
  stored_cluster=$(sed -n 's/^cluster.id=//p' "$KAFKA_LOG_DIRS/meta.properties")
  stored_node=$(sed -n 's/^node.id=//p' "$KAFKA_LOG_DIRS/meta.properties")
  if [[ "$stored_cluster" != "$CLUSTER_ID" || "$stored_node" != "$KAFKA_NODE_ID" ]]; then
    echo 'Kafka identity differs from stored metadata; refusing to alter existing storage' >&2
    exit 1
  fi
elif [[ -n "$(find "$KAFKA_LOG_DIRS" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
  echo 'Nonempty Kafka data has no identity metadata; refusing to format it' >&2
  exit 1
fi
# A newly mounted Railway volume can be root-owned. Fix its top-level directory
# at runtime, then run the official Kafka entrypoint as its unprivileged user.
chown appuser:appuser /var/lib/kafka "$KAFKA_LOG_DIRS"
exec su-exec appuser /etc/kafka/docker/run
