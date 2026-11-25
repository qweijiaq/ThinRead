import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const root = process.cwd()
const allowed = new Set([
  'browser:capture',
  'reader:quote',
  'notes:write',
  'model:call',
  'network:fetch',
  'ui:panel',
])
const manifestPaths = ['browser-extension/manifest.json'].map((file) => path.join(root, file))
const errors = []
let checked = 0

/**
 * 校验 popup 页面引用到的每个脚本。原来硬编码 `popup.js` + `existsSync` 的组合在脚本改名
 * （例如 `popup-main.js`）或换目录时直接静默跳过，这条规则实际上不可失败。
 * 改成从 HTML 里解析 `<script src>`：找不到脚本、指向远程地址、文件缺失、语法错误都算失败。
 */
function checkPopupScripts(label, baseDir, html) {
  const sources = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)].map((match) => match[1])
  if (sources.length === 0) {
    errors.push(`${label}: popup 页面没有引用任何脚本，语法检查会变成空跑`)
    return
  }
  for (const src of sources) {
    if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(src)) {
      errors.push(`${label}: popup 不能引用远程脚本（${src}）`)
      continue
    }
    const scriptPath = path.resolve(baseDir, src)
    if (!fs.existsSync(scriptPath)) {
      errors.push(`${label}: popup 引用的脚本不存在（${src}）`)
      continue
    }
    try {
      // 只解析、不构造可执行函数：`new Function(source)` 既是被禁用的字符串→代码编译路径，
      // 语义也和真实脚本不一致（函数体允许顶层 return，却不允许顶层 await）。
      new vm.Script(fs.readFileSync(scriptPath, 'utf8'), { filename: scriptPath })
    } catch (error) {
      errors.push(`${path.relative(root, scriptPath)} 语法错误：${error.message}`)
    }
  }
}

for (const manifestPath of manifestPaths) {
  if (!fs.existsSync(manifestPath)) {
    errors.push(`缺少 ${path.relative(root, manifestPath)}`)
    continue
  }
  checked++
  const label = path.relative(root, manifestPath)
  const extensionDir = path.dirname(manifestPath)
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    errors.push(`${label} 不是合法 JSON：${error.message}`)
    continue
  }
  // `null`、`"x"`、`[]` 都是合法 JSON 但不是 manifest：直接读属性会抛 TypeError
  // （`null.action` 立即崩），把脚本变成未捕获异常而不是一条可读的检查结果。
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    errors.push(`${label}: manifest 必须是 JSON 对象`)
    continue
  }
  const popup = manifest.action?.default_popup
  if (popup !== undefined && typeof popup !== 'string') {
    errors.push(`${label}: action.default_popup 必须是字符串`)
  } else if (popup) {
    const popupPath = path.join(extensionDir, popup)
    if (!fs.existsSync(popupPath)) {
      errors.push(`${label}: 找不到 action.default_popup ${popup}`)
    } else {
      checkPopupScripts(label, path.dirname(popupPath), fs.readFileSync(popupPath, 'utf8'))
    }
  }
  if (manifest.manifest_version !== 3) errors.push(`${label}: 需要 manifest_version 3`)
  if (!manifest.name || !manifest.version) errors.push(`${label}: 缺少 name 或 version`)
  const capabilities = manifest.thinread?.capabilities
  if (!Array.isArray(capabilities) || capabilities.length === 0) {
    errors.push(`${label}: 缺少 thinread.capabilities`)
  } else {
    for (const capability of capabilities) {
      if (!allowed.has(capability)) errors.push(`${label}: 未声明的能力 ${capability}`)
    }
    if (capabilities.includes('browser:capture')) {
      // 来自 JSON 的数组可能写成字符串/对象：`new Set("activeTab")` 会被拆成单字符集合，
      // 让 `has('activeTab')` 恒为 false（报错信息误导）；`new Set(123)` 直接抛 TypeError。
      const permissions = manifest.permissions
      if (!Array.isArray(permissions)) {
        errors.push(`${label}: permissions 必须是数组`)
      } else {
        const granted = new Set(permissions)
        if (!granted.has('activeTab')) errors.push(`${label}: browser:capture 需要 activeTab`)
        if (!granted.has('scripting')) errors.push(`${label}: browser:capture 需要 scripting`)
      }
      const hosts = manifest.host_permissions ?? []
      if (!Array.isArray(hosts)) errors.push(`${label}: host_permissions 必须是数组`)
      else if (hosts.includes('<all_urls>')) errors.push(`${label}: browser:capture 不应申请 <all_urls>`)
    }
  }
}

if (errors.length > 0) {
  console.error('[check:capabilities] 失败')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log(`[check:capabilities] PASSED · ${checked} 个扩展`)
