#!/bin/zsh
cd -- "${0:A:h}"
runtime_node="/Users/provest/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"
if [[ ! -x "$runtime_node" ]]; then runtime_node="$(command -v node)"; fi
if [[ ! -x "$runtime_node" ]]; then
  print '需要 Node.js 24 或以上才能启动工作台。'
  read '?按回车关闭…'
  exit 1
fi
"$runtime_node" scripts/launch-local.mjs
if [[ $? -ne 0 ]]; then read '?启动失败，按回车关闭…'; fi
