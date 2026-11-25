/**
 * 扩展能力白名单：数组是运行时唯一来源，`ExtensionCapability` 由它派生。
 * 类型是从它推出来的，所以「新增能力」只有一处要改；`scripts/check-capabilities.mjs`
 * 目前仍自带一份同名白名单（`scripts/` 不在本线改动边界），改清单时要一并核对。
 */
export const EXTENSION_CAPABILITIES = [
  'browser:capture',
  'reader:quote',
  'notes:write',
  'model:call',
  'network:fetch',
  'ui:panel',
] as const

export type ExtensionCapability = (typeof EXTENSION_CAPABILITIES)[number]

export interface ExtensionManifest {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly capabilities: readonly ExtensionCapability[]
  readonly entry: string
}

/** 冻结清单：这份能力列表就是扩展权限白名单，任何导入方都不应该能就地 push/改写。 */
function defineExtension(manifest: ExtensionManifest): ExtensionManifest {
  return Object.freeze({
    ...manifest,
    capabilities: Object.freeze([...manifest.capabilities]),
  })
}

/** 当前内置扩展；未来可替换成从 extensions/ 目录读取的清单。 */
export const BUILTIN_EXTENSIONS: readonly ExtensionManifest[] = Object.freeze([
  defineExtension({
    id: 'browser-capture',
    name: '浏览器网页收录',
    description: '把当前网页或选中段落发送到 ThinRead。',
    capabilities: ['browser:capture'],
    entry: 'browser-extension/',
  }),
])
