import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

/**
 * 主进程 esbuild 的外部依赖清单只允许有一份来源：`scripts/externals.mjs`。
 *
 * 生产构建（`scripts/build-electron.mjs`）与测试构建（`scripts/run-tests.mjs`）各自
 * 硬编码过一份，测试那份少了 `@huggingface/transformers` / `onnxruntime-node`：当前
 * `tests/` 还没引到语义索引模块所以侥幸能跑，但任何测试一旦（直接或间接）引入
 * `electron/semantic.ts` 之类，esbuild 就会把 ONNX 原生模块打进来，构建失败或产物异常，
 * 而报错信息完全指不到「清单没对齐」这件事。只能在测试里钉住这条不变式。
 */

const root = process.cwd()
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8')

const externalsSource = read(path.join('scripts', 'externals.mjs'))
const buildScript = read(path.join('scripts', 'build-electron.mjs'))
const testScript = read(path.join('scripts', 'run-tests.mjs'))

/** 从 `ELECTRON_EXTERNALS = [...]` 的字面量里取出字符串项。 */
function declaredExternals(): string[] {
  const body = /export const ELECTRON_EXTERNALS\s*=\s*\[([\s\S]*?)\]/.exec(externalsSource)?.[1]
  assert.ok(body, 'scripts/externals.mjs 里找不到 ELECTRON_EXTERNALS 数组')
  return [...body.matchAll(/'([^']+)'/g)].map((match) => match[1]!)
}

/** 原生二进制 / prebuilt / 纯 ESM 依赖，任何一处漏掉都会在打包时炸。 */
const REQUIRED_EXTERNALS = [
  'electron',
  'pdfjs-dist',
  'pdfjs-dist/*',
  '@huggingface/transformers',
  'onnxruntime-node',
  '@napi-rs/canvas',
]

test('外部依赖清单包含全部原生 / prebuilt 依赖', () => {
  const declared = declaredExternals()
  for (const required of REQUIRED_EXTERNALS) {
    assert.ok(declared.includes(required), `scripts/externals.mjs 缺少外部依赖 ${required}`)
  }
})

test('生产构建与测试构建都从同一份清单取外部依赖，不再各写一份', () => {
  for (const [name, source] of [
    ['scripts/build-electron.mjs', buildScript],
    ['scripts/run-tests.mjs', testScript],
  ] as const) {
    assert.ok(source.includes("from './externals.mjs'"), `${name} 应从 scripts/externals.mjs 读取清单`)
    assert.ok(/external:\s*ELECTRON_EXTERNALS\b/.test(source), `${name} 的 esbuild 配置应使用 ELECTRON_EXTERNALS`)
    for (const item of REQUIRED_EXTERNALS) {
      assert.ok(!source.includes(`'${item}'`), `${name} 不应再硬编码外部依赖 ${item}`)
    }
  }
})
