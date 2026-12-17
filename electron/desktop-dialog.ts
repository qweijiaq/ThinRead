import { app, BrowserWindow, type MessageBoxOptions, type OpenDialogOptions, type SaveDialogOptions } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'

type Mode = 'open' | 'folder' | 'save' | 'confirm'
type Options = Pick<OpenDialogOptions, 'title' | 'filters' | 'defaultPath'> & Partial<Pick<MessageBoxOptions, 'message' | 'detail' | 'buttons'>>
type Request = { action?: unknown; name?: unknown }
/** 校验文件名字符串是否合法。 */
function validName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value !== '.' && value !== '..' &&
    !/[\x00-\x1f/\\]/.test(value) && (process.platform !== 'win32' || !/[:*?"<>|]/.test(value))
}

// Each picker has a private, sandboxed preload. No file API is exposed to the reading window.
async function present(mode: Mode, options: Options, owner?: BrowserWindow): Promise<string | null> {
  if (!app.isReady()) return null
  const win = new BrowserWindow({
    width: mode === 'confirm' ? 530 : 740, height: mode === 'confirm' ? 420 : 520,
    frame: false, resizable: false, show: false, parent: owner, modal: !!owner,
    title: options.title || '页边', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'picker.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  const contents = win.webContents
  contents.setWindowOpenHandler(() => ({action:'deny'}))
  contents.on('will-navigate', event => event.preventDefault())
  const shortcuts = new Map(['home','desktop','documents','downloads'].map((key) =>
    [key, app.getPath(key as 'home'|'desktop'|'documents'|'downloads')]))
  if (process.platform === 'darwin') shortcuts.set('volumes','/Volumes')
  let directory = app.getPath(mode === 'save' ? 'documents' : 'home')
  const extensions = options.filters?.flatMap(f => f.extensions.map(ext => ext.toLowerCase())) ?? []
  /** 判断文件是否满足扩展名过滤条件。 */
  const accepts = (file: string) => !extensions.length || extensions.includes(path.extname(file).slice(1).toLowerCase())
  let replacement: string | null = null
  let selected: string | null = null
  const finished = new Promise<string | null>(resolve => win.once('closed', () => resolve(selected)))
  let busy = false
  /** 向文件选择器视图推送目录数据。 */
  const send = (data: object) => { if (!win.isDestroyed()) contents.send('picker:view', data) }
  /** 列出目录中的子项并加入待选列表。 */
  async function list(next: string): Promise<void> {
    const files = await fs.readdir(next, {withFileTypes:true})
    const rows = files.filter(f => f.isDirectory() || (mode !== 'folder' && f.isFile() && accepts(f.name)))
      .map(f => ({name:f.name, folder:f.isDirectory()}))
      .sort((a,b) => Number(b.folder)-Number(a.folder) || a.name.localeCompare(b.name,'zh',{numeric:true}))
    directory = next
    send({directory, rows})
  }
  /** 关闭选择窗口并保存最终结果。 */
  function done(result: string | null): void {
    selected = result
    if (!win.isDestroyed()) win.destroy()
  }
  contents.ipc.on('picker:action', async (event, input: Request) => {
    if (event.senderFrame !== contents.mainFrame || !input || typeof input.action !== 'string') return
    const {action, name} = input
    if (action === 'cancel') return done(null)
    if (busy) return
    busy = true
    try {
      const previous = replacement
      replacement = null
      if (mode === 'confirm') {
        if (action === 'accept') done('confirmed')
        return
      }
      if (action === 'shortcut' && typeof name === 'string' && shortcuts.has(name)) return await list(shortcuts.get(name)!)
      if (action === 'parent') return await list(path.dirname(directory))
      if (action === 'refresh') return await list(directory)
      if (action === 'folder' && mode === 'folder') return done(directory)
      if (!validName(name)) return send({error:'请输入有效的名称'})
      const target = path.join(directory,name)
      if (action === 'mkdir') {
        await fs.mkdir(target)
        return await list(target)
      }
      if (action === 'enter' && (await fs.lstat(target)).isDirectory()) return await list(target)
      if ((action !== 'accept' && !(mode === 'save' && action === 'replace')) || mode === 'folder') return
      if (mode === 'open') {
        if (accepts(name) && (await fs.lstat(target)).isFile()) done(target)
        return
      }
      const file = accepts(name) ? target : target + '.' + extensions[0]
      const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (stat && !stat.isFile()) return send({error:'无法写入该位置，请更换名称'})
      if (stat && (action !== 'replace' || previous !== file)) {
        replacement = file
        return send({overwrite:path.basename(file)})
      }
      done(file)
    } catch (error) {
      send({error: error instanceof Error ? error.message : String(error)})
    } finally { busy = false }
  })
  contents.once('render-process-gone', () => done(null))
  try {
    await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'"><body></body></html>'))
    const theme = owner && !owner.isDestroyed() ? await owner.webContents.executeJavaScript('document.documentElement.className').catch(() => '') : ''
    if (win.isDestroyed()) return finished
    send({mode, theme, title:options.title, message:options.message, detail:options.detail, buttons:options.buttons,
      filename:path.basename(options.defaultPath || ''), shortcuts:[...shortcuts.keys()], extensions})
    win.show()
    if (mode !== 'confirm') await list(directory).catch(() => list(app.getPath('home')))
  } catch (error) {
    if (!win.isDestroyed()) send({error:String(error)})
    if (!win.isDestroyed() && !win.isVisible()) done(null)
  }
  return finished
}
export const dialog = {
  /** 显示打开对话框。 */
  async showOpenDialog(parent: BrowserWindow | OpenDialogOptions, opts?: OpenDialogOptions) {
    const options = parent instanceof BrowserWindow ? opts! : parent
    const result = await present(options.properties?.includes('openDirectory') ? 'folder' : 'open', options, parent instanceof BrowserWindow ? parent : undefined)
    return {canceled: !result, filePaths: result ? [result] : []}
  },
  /** 显示保存对话框。 */
  async showSaveDialog(parent: BrowserWindow | SaveDialogOptions, opts?: SaveDialogOptions) {
    const options = parent instanceof BrowserWindow ? opts! : parent
    const result = await present('save',options,parent instanceof BrowserWindow ? parent : undefined)
    return {canceled: !result, filePath: result ?? ''}
  },
  /** 显示消息盒子。 */
  async showMessageBox(parent: BrowserWindow | MessageBoxOptions, opts?: MessageBoxOptions) {
    const options = parent instanceof BrowserWindow ? opts! : parent
    const result = await present('confirm',options,parent instanceof BrowserWindow ? parent : undefined)
    return {response:result ? 0 : options.cancelId ?? 1}
  },
  /** 显示错误盒子。 */
  async showErrorBox(title: string, message: string) {
    await present('confirm',{title,message,buttons:['关闭']})
  }
}
