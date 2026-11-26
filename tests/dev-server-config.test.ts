import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

/**
 * dev server 的地址（host + port）只允许有一份来源：`scripts/dev-server.json`。
 *
 * 这条不变式以前靠人记：端口同时写死在 `vite.config.ts`、`scripts/dev.mjs` 的
 * `vite --port 5173 --strictPort` 和 `index.html` 的 CSP 里。CLI 参数优先级高于配置文件，
 * 所以改 vite.config.ts 完全不生效；而绕过 CLI 改端口时 HMR websocket 又会被 CSP 拦掉，
 * 表现为热更新静默失效。三处都不在常规类型检查的覆盖范围内（配置文件此前根本没有被 tsc 看到），
 * 只能在测试里钉住：谁再抄一个端口进去，这里就会红。
 */

const root = process.cwd()
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8')

const devServer = JSON.parse(read(path.join('scripts', 'dev-server.json'))) as {
  host?: unknown
  port?: unknown
}
const devScript = read(path.join('scripts', 'dev.mjs'))
const viteConfig = read('vite.config.ts')
const html = read('index.html')

const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? ''

test('dev-server.json 是回环地址上的合法端口', () => {
  assert.equal(typeof devServer.host, 'string', 'dev-server.json 缺少 host')
  assert.equal(typeof devServer.port, 'number', 'dev-server.json 缺少 port')
  const { host, port } = devServer as { host: string; port: number }
  // 本地优先应用的数据都在本机，dev server 不应监听可被局域网访问的地址。
  assert.match(host, /^(?:127\.0\.0\.1|localhost)$/, `host 应为回环地址，实际 ${host}`)
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536, `port 不合法：${port}`)
})

test('dev.mjs 与 vite.config.ts 都从 dev-server.json 取地址，不写死端口', () => {
  const port = String((devServer as { port: number }).port)
  assert.ok(devScript.includes('dev-server.json'), 'scripts/dev.mjs 应读取 scripts/dev-server.json')
  assert.ok(
    viteConfig.includes('./scripts/dev-server.json'),
    'vite.config.ts 应读取 scripts/dev-server.json',
  )
  assert.ok(!devScript.includes(port), `scripts/dev.mjs 不应再写死端口 ${port}`)
  assert.ok(!viteConfig.includes(port), `vite.config.ts 不应再写死端口 ${port}`)
  // 端口只能由配置文件决定：CLI 参数会覆盖配置，正是原来"改配置没生效"的原因。
  assert.ok(
    !/['"]vite['"],\s*\[[^\]]*--port/.test(devScript),
    'scripts/dev.mjs 不应再用 --port 覆盖 vite.config.ts',
  )
})

test('index.html 的 dev 端点由 vite 按命令注入，不进产物', () => {
  assert.ok(csp, 'index.html 缺少 Content-Security-Policy')
  const placeholder = /const DEV_CONNECT_SRC_PLACEHOLDER = '([^']+)'/.exec(viteConfig)?.[1]
  assert.ok(placeholder, 'vite.config.ts 里找不到 DEV_CONNECT_SRC_PLACEHOLDER')
  assert.ok(csp.includes(placeholder), `CSP 应保留占位符 ${placeholder}`)
  assert.match(
    csp,
    new RegExp(`connect-src 'self'${placeholder}`),
    'CSP 的 connect-src 应为 self + dev 端点占位符',
  )
  assert.ok(
    !csp.includes(String((devServer as { port: number }).port)),
    'CSP 不应写死 dev 端口',
  )
  // 占位符必须在两种 command 下都被替换掉：serve 注入端点，build 注入空串。
  assert.match(viteConfig, /isServe \?/, 'vite.config.ts 需要按 command 区分注入内容')
})
