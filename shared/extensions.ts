export type ExtensionCapability =
  | 'browser:capture'
  | 'reader:quote'
  | 'notes:write'
  | 'model:call'
  | 'network:fetch'
  | 'ui:panel'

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
