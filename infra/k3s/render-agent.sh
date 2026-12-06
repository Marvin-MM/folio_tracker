#!/usr/bin/env bash
set -euo pipefail

image=${1:-}
if [[ ! "$image" =~ ^docker\.io/[a-z0-9][a-z0-9_-]*/[a-z0-9][a-z0-9_.-]*@sha256:[0-9a-f]{64}$ ]]; then
  echo 'Expected docker.io/<owner>/<repository>@sha256:<64 lowercase hex digits>.' >&2
  exit 2
fi

directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
sed "s|image: folio-agent-api:release|image: $image|" "$directory/agent-api.yaml"
