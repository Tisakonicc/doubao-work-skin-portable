#!/bin/zsh
# 豆包皮肤 · 绿色版启动器（macOS）
# 双击即带皮肤启动豆包工作；数据与皮肤都在本文件夹内。
cd "$(dirname "$0")" || exit 1
unset NODE_OPTIONS NODE_PATH
export DWS_STATE_ROOT="$PWD/data"
export DWS_SKINS_DIR="$PWD/skins"

if [[ -x "runtime/bin/node" ]]; then
  NODE="runtime/bin/node"
elif command -v node >/dev/null 2>&1; then
  NODE="node"
else
  osascript -e 'display dialog "缺少 Node.js 运行时（≥22）。请使用 Windows 绿色包，或在本目录放入 runtime/bin/node。" buttons {"好"} default button 1 with title "豆包皮肤"' >/dev/null 2>&1
  exit 1
fi

"$NODE" skin.mjs start
result=$?
if (( result == 2 )); then
  "$NODE" skin.mjs start --force
  result=$?
fi
if (( result != 0 )); then
  osascript -e 'display dialog "皮肤启动失败，请查看同目录终端输出的原因。" buttons {"好"} default button 1 with title "豆包皮肤"' >/dev/null 2>&1
fi
exit $result
