#!/bin/zsh
cd -- "${0:A:h}"
runtime_node="/Users/provest/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"
if [[ ! -x "$runtime_node" ]]; then runtime_node="$(command -v node)"; fi
"$runtime_node" scripts/launch-local.mjs --stop
