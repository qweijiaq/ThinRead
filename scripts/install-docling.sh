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

# docling-parse.py 依赖 docling 2.x 的内部 API（HeadingHierarchyOptions / PdfPipelineOptions /
# PdfFormatOption 这几个 datamodel 路径随时可能在大版本里搬家），所以固定上限：不固定时 pip 会
# 装到未验证的新大版本，安装脚本「成功」，真正解析 PDF 时才抛 ImportError/AttributeError，
# 用户白等一次深度解析。要试新版用 DOCLING_SPEC 覆盖，例如
#   DOCLING_SPEC='docling>=3,<4' bash scripts/install-docling.sh
DOCLING_SPEC="${DOCLING_SPEC:-docling>=2.0,<3}"

"$VENV_DIR/bin/pip" install --upgrade pip || fail_install "升级 pip 失败"
"$VENV_DIR/bin/pip" install "$DOCLING_SPEC" || fail_install "pip install $DOCLING_SPEC 失败"

# 装完立刻自检，而且要用 docling-parse.py 真正 import 的那几个符号去验收：
# 只 `import docling` 的话，内部 API 被挪走时依然「自检通过」，直到解析 PDF 才炸。
# 另外也覆盖 venv 位置与应用侧查找路径不一致的情况（用户只会看到「请安装 Docling」）。
VENV_PYTHON="$VENV_DIR/bin/python"
DOCLING_ACCEPTANCE='
import pypdfium2  # noqa: F401
from docling.datamodel.base_models import InputFormat  # noqa: F401
from docling.datamodel.pipeline_options import HeadingHierarchyOptions, PdfPipelineOptions  # noqa: F401
from docling.document_converter import DocumentConverter, PdfFormatOption  # noqa: F401
import docling
print(getattr(docling, "__version__", "unknown"))
'
if [[ ! -x "$VENV_PYTHON" ]]; then
  echo "安装失败：$VENV_PYTHON 不存在（虚拟环境不完整）。" >&2
  exit 1
fi
if ! DOCLING_VERSION="$("$VENV_PYTHON" -c "$DOCLING_ACCEPTANCE" 2>&1)"; then
  echo "安装失败：$VENV_PYTHON 无法导入 docling-parse.py 需要的模块。" >&2
  echo "  验收命令：$VENV_PYTHON -c '<docling/pypdfium2/HeadingHierarchyOptions 等符号>'" >&2
  echo "  $DOCLING_VERSION" >&2
  echo "多半是装到了不兼容的大版本：请重跑本脚本（默认 $DOCLING_SPEC），" >&2
  echo "或显式指定已验证的版本，例如 DOCLING_SPEC='docling==2.28.0' bash scripts/install-docling.sh" >&2
  echo "也可以手动指定解释器：export THINREAD_DOCLING_PYTHON=/path/to/python" >&2
  exit 1
fi

echo "完成（docling ${DOCLING_VERSION}，$VENV_PYTHON）。重启页边后，在 PDF 导入或重新解析时勾选「Docling 深度解析」。"
echo "如果页边仍显示未安装 Docling，请设置：export THINREAD_DOCLING_PYTHON=$VENV_PYTHON"
echo "如果下载模型超时，可以在运行前设置：export HF_ENDPOINT=https://hf-mirror.com"
