import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// 带 import attributes：Vite 8 的 native config loader 只认这种 JSON 导入形态（否则会警告未来不兼容）。
import devServer from './scripts/dev-server.json' with { type: 'json' }

/**
 * dev server 的地址只有一份来源：`scripts/dev-server.json`。
 *
 * 这里和 `scripts/dev.mjs` 都读它——以前端口在三个地方各写一遍（本文件 `server.port`、
 * dev.mjs 的 `vite --port <端口> --strictPort`、index.html 的 CSP），而 CLI 参数的优先级
 * 高于配置文件，改本文件根本不生效；哪天绕过 CLI 改了端口，HMR websocket 又会被 CSP
 * 直接拦掉，表现为热更新静默失效。现在只剩这一份数据，CSP 片段由下面的插件按命令注入。
 */
const DEV_CONNECT_SRC_PLACEHOLDER = '%DEV_CONNECT_SRC%'

const devOrigin = `${devServer.host}:${devServer.port}`

/**
 * index.html 是 dev 与 prod 共用的手写外壳。之前 CSP 里直接写死了 dev 端口的 ws/http 来源，
 * 生产构建也带着这条放行项；改成占位符后：serve 时替换成 `ws://host:port http://host:port`，
 * build 时替换成空串，生产 CSP 不再多开一个本机端口。
 */
function devConnectSrcPlugin(): Plugin {
  let isServe = false
  return {
    name: 'dev-connect-src',
    configResolved(config) {
      isServe = config.command === 'serve'
    },
    transformIndexHtml(html) {
      // replaceAll 而不是 replace：占位符在 index.html 里只应出现在 CSP 中，
      // 但只要注释里也写了一次，replace 就会先命中注释、把 CSP 那条留在产物里。
      return html.replaceAll(
        DEV_CONNECT_SRC_PLACEHOLDER,
        isServe ? ` ws://${devOrigin} http://${devOrigin}` : '',
      )
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), devConnectSrcPlugin()],
  server: {
    // 本地优先应用的数据（笔记、SQLite）都在本机：显式绑回环地址，
    // 避免 host 语义变化（Vite 默认按 DNS 解析结果监听）后开发服务器意外暴露到局域网。
    host: devServer.host,
    port: devServer.port,
    strictPort: true,
  },
  build: { outDir: 'dist', emptyOutDir: true },
})
