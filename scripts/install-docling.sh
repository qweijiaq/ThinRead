#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${1:-$HOME/Library/Application Support/reading-notes}"
if [[ "$(uname -s)" != "Darwin" ]]; then
  # 必须和应用侧一致：Linux 上 Electron 的 userData 是 ${XDG_CONFIG_HOME:-$HOME/.config}/reading-notes，
  # 而 electron/parsers/docling.ts 的 candidatePythons() 只查这个目录和 macOS 路径。
  DATA_DIR="${1:-${XDG_CONFIG_HOME:-$HOME/.config}/reading-notes}"
fi

PYTHON="${PYTHON:-}"
if [[ -z "$PYTHON" ]]; then
  for candidate in python3.12 python3.13 python3.11 python3.10 python3; do
    if command -v "$candidate" >/dev/null 2>&1; then
      if "$candidate" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null; then
        PYTHON="$candidate"
        break
      fi
    fi
  done
fi

if [[ -z "$PYTHON" ]]; then
  echo "需要 Python 3.10 或更高版本。请先安装 Python，再重新运行。"
  exit 1
fi

echo "使用 $($PYTHON --version 2>&1) 安装 Docling 到：$DATA_DIR/docling-venv"
"$PYTHON" -m venv "$DATA_DIR/docling-venv"
"$DATA_DIR/docling-venv/bin/pip" install --upgrade pip
"$DATA_DIR/docling-venv/bin/pip" install docling

# 装完立刻自检：venv 位置和应用侧的查找路径不一致时，用户只会看到「请安装 Docling」。
VENV_PYTHON="$DATA_DIR/docling-venv/bin/python"
if [[ ! -x "$VENV_PYTHON" ]] || ! "$VENV_PYTHON" -c 'import docling' >/dev/null 2>&1; then
  echo "安装失败：$VENV_PYTHON 无法导入 docling。" >&2
  echo "可以手动指定解释器：export THINREAD_DOCLING_PYTHON=/path/to/python" >&2
  exit 1
fi

echo "完成（$VENV_PYTHON）。重启页边后，在 PDF 导入或重新解析时勾选「Docling 深度解析」。"
echo "如果页边仍显示未安装 Docling，请设置：export THINREAD_DOCLING_PYTHON=$VENV_PYTHON"
echo "如果下载模型超时，可以在运行前设置：export HF_ENDPOINT=https://hf-mirror.com"
