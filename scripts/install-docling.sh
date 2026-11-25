#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${1:-$HOME/Library/Application Support/reading-notes}"
if [[ "$(uname -s)" != "Darwin" ]]; then
  # 必须和应用侧一致：Linux 上 Electron 的 userData 是 ${XDG_CONFIG_HOME:-$HOME/.config}/reading-notes，
  # 而 electron/parsers/docling.ts 的 candidatePythons() 只查这个目录和 macOS 路径。
  DATA_DIR="${1:-${XDG_CONFIG_HOME:-$HOME/.config}/reading-notes}"
fi

VENV_DIR="$DATA_DIR/docling-venv"

# 存在性 + 版本校验抽成一个函数：外部传进来的 PYTHON 也要过同样的检查。
# 否则 PYTHON=/path/to/nope 只会在后面打印一行空版本（`命令替换` 的失败不算 echo 的退出码，
# set -e 抓不到），PYTHON=python3.9 则会装出一个应用侧用不了的 venv。
usable_python() {
  local candidate="${1:-}"
  [[ -n "$candidate" ]] || return 1
  command -v "$candidate" >/dev/null 2>&1 || return 1
  "$candidate" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null
}

PYTHON="${PYTHON:-}"
if [[ -n "$PYTHON" ]]; then
  if ! usable_python "$PYTHON"; then
    echo "指定的 PYTHON=$PYTHON 不可用：找不到该解释器，或版本低于 3.10。" >&2
    echo "请改成 3.10+ 的解释器路径，或 unset PYTHON 让脚本自动探测。" >&2
    exit 1
  fi
else
  for candidate in python3.12 python3.13 python3.11 python3.10 python3; do
    if usable_python "$candidate"; then
      PYTHON="$candidate"
      break
    fi
  done
fi

if [[ -z "$PYTHON" ]]; then
  echo "需要 Python 3.10 或更高版本。请先安装 Python，再重新运行。"
  exit 1
fi

# 半成品 venv 会让主进程 candidatePythons() 误判「已安装 Docling」，之后一直报
# 「检测到 venv 但 import docling 失败」，重跑又会复用这个坏目录 —— 失败时一律清掉。
cleanup_venv() {
  rm -rf "$VENV_DIR"
}

fail_install() {
  echo "安装 Docling 失败：$1" >&2
  echo "已清理可能损坏的虚拟环境：$VENV_DIR" >&2
  echo "如果失败原因是下载模型超时，可以重跑时设置：export HF_ENDPOINT=https://hf-mirror.com" >&2
  cleanup_venv
  exit 1
}

echo "使用 $("$PYTHON" --version 2>&1) 安装 Docling 到：$VENV_DIR"
mkdir -p "$DATA_DIR"

if ! "$PYTHON" -m venv "$VENV_DIR"; then
  echo "创建虚拟环境失败：$VENV_DIR" >&2
  echo "Debian/Ubuntu 上通常是没装 python3-venv：sudo apt install python3-venv（版本号与 $("$PYTHON" --version 2>&1) 一致）。" >&2
  cleanup_venv
  exit 1
fi

# 缺 python3-venv 时 `python -m venv` 可能「成功」退出却没装 pip，
# 下一步会以 `No such file or directory: .../bin/pip` 收场，用户看不出该装什么。
if [[ ! -x "$VENV_DIR/bin/pip" ]]; then
  echo "虚拟环境里没有 pip：$VENV_DIR/bin/pip 不存在。" >&2
  echo "Debian/Ubuntu 上请先安装 python3-venv 并重跑，或改用 python.org 的官方安装包。" >&2
  cleanup_venv
  exit 1
fi

"$VENV_DIR/bin/pip" install --upgrade pip || fail_install "升级 pip 失败"
"$VENV_DIR/bin/pip" install docling || fail_install "pip install docling 失败"

# 装完立刻自检：venv 位置和应用侧的查找路径不一致时，用户只会看到「请安装 Docling」。
VENV_PYTHON="$VENV_DIR/bin/python"
if [[ ! -x "$VENV_PYTHON" ]] || ! "$VENV_PYTHON" -c 'import docling' >/dev/null 2>&1; then
  echo "安装失败：$VENV_PYTHON 无法导入 docling。" >&2
  echo "可以手动指定解释器：export THINREAD_DOCLING_PYTHON=/path/to/python" >&2
  exit 1
fi

echo "完成（$VENV_PYTHON）。重启页边后，在 PDF 导入或重新解析时勾选「Docling 深度解析」。"
echo "如果页边仍显示未安装 Docling，请设置：export THINREAD_DOCLING_PYTHON=$VENV_PYTHON"
echo "如果下载模型超时，可以在运行前设置：export HF_ENDPOINT=https://hf-mirror.com"
