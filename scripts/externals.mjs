/**
 * 主进程 esbuild 打包的外部依赖清单，**唯一来源**。
 *
 * 两处构建都读这份清单：生产构建 `scripts/build-electron.mjs` 与测试构建
 * `scripts/run-tests.mjs`。此前两处各自硬编码一份，测试那份少写了
 * `@huggingface/transformers` / `onnxruntime-node`：只要有个测试（直接或间接）引入
 * `electron/semantic.ts` 这类模块，esbuild 就会尝试把 ONNX 原生模块打进来，
 * 产物既跑不起来、也看不出是「外部依赖清单没对齐」。
 *
 * 这里的每一项都是原生二进制 / prebuilt / 纯 ESM 依赖：交给运行期 `require` 解析，
 * 不要打进 bundle（`package.json` 的 `build.asarUnpack` 已经把它们的目录解包到磁盘上）。
 */
export const ELECTRON_EXTERNALS = [
  'electron',
  'pdfjs-dist',
  'pdfjs-dist/*',
  '@huggingface/transformers',
  'onnxruntime-node',
  '@napi-rs/canvas',
  'mermaid',
]
