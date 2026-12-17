import { Button, Field } from './Controls.js'
import { Checkbox } from './Checkbox.js'
import { useEffect, useState, type JSX } from 'react'

import type { MergeSnapshotResult, SyncMergePolicy, SyncSnapshot, WebDavConfigView, WebDavInspection } from '../../shared/types.js'
import { bridge } from '../lib/bridge.js'
import { messageOf } from '../lib/errors.js'
import { t, useLocale } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { MergeConflictReport, MergePolicySelect } from './MergeConflictReport.js'
import { fullDateTime } from './locale-date.js'

/**
 * 时间戳的统一解析口径（#247）：能解析成数字就用数字，解析不了（空串、旧格式、被手改过的配置）
 * 一律当作「没有这个时间」。
 *
 * 原来这里直接比字符串（`latest > (lastPullAt || lastPushAt || '')`），依赖 ISO 串的字典序：
 * 远端 `createdAt` 由 `electron/webdav-sync.ts` 的 `createdAtFromName()` 固定成
 * `YYYY-MM-DDTHH:mm:ss.000Z`，而 `lastPullAt/lastPushAt` 是本进程 `new Date().toISOString()`——
 * 只要一侧少了毫秒（旧配置、手写配置、别的时区偏移写法），字典序就会把「其实更早」判成更新，
 * 「远端有更新」这个提示直接失真。归一到毫秒数后不再依赖字符串格式。
 */
function timestampOf(value: string | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed
}

/**
 * 「远端有比本地更新的快照」的唯一判据：列表首项（最新）严格晚于上次拉取/推送时间。
 * 原来这套表达式在挂载、保存并测试、推送三处各写一遍，删除分支干脆漏了。
 */
function remoteHasNewSnapshot(items: SyncSnapshot[], config: WebDavConfigView | null): boolean {
  if (!config) return false
  const latest = items[0]?.createdAt
  if (!latest) return false
  const latestAt = timestampOf(latest)
  if (latestAt === Number.NEGATIVE_INFINITY) return false
  const lastSyncAt = Math.max(timestampOf(config.lastPullAt), timestampOf(config.lastPushAt))
  return latestAt > lastSyncAt
}

/** WebDAV 快照同步：和本地文件夹同步一样是手动快照，不实时改动远端。 */
export function WebDavPanel(): JSX.Element {
  // t() 与日期格式都不订阅语言变化：不调 useLocale() 的话，面板开着切语言不会重渲染。
  useLocale()
  const [config, setConfig] = useState<WebDavConfigView | null>(null)
  const [url, setUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [remotePath, setRemotePath] = useState('ThinRead')
  const [passphrase, setPassphrase] = useState('')
  const [notesOnly, setNotesOnly] = useState(false)
  const [autoPushDaily, setAutoPushDaily] = useState(false)
  const [checkOnStartup, setCheckOnStartup] = useState(true)
  const [snapshots, setSnapshots] = useState<SyncSnapshot[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [remoteNew, setRemoteNew] = useState(false)
  const [mergePolicy, setMergePolicy] = useState<SyncMergePolicy>('newest')
  const [mergeResult, setMergeResult] = useState<MergeSnapshotResult | null>(null)
  const [inspection, setInspection] = useState<WebDavInspection | null>(null)
  /** `WebDavInspection` 本身不带快照名，单独记一份「这份比较结果属于哪个快照」。 */
  const [inspectionName, setInspectionName] = useState<string | null>(null)
  const [snapshotBusy, setSnapshotBusy] = useState(false)
  /** 整库恢复后需要重载应用；由用户点按钮触发，不再用 800ms 定时器偷偷刷新。 */
  const [pendingReload, setPendingReload] = useState(false)

  useEffect(() => {
    let cancelled = false
    void bridge
      .getWebDavConfig()
      .then((next) => {
        if (cancelled) return
        setConfig(next)
        setUrl(next.url)
        setUsername(next.username)
        setRemotePath(next.remotePath)
        setAutoPushDaily(next.autoPushDaily)
        setCheckOnStartup(next.checkOnStartup)
        // 「启动时检查远端更新」关掉时不在挂载阶段发 PROPFIND：主进程的
        // runWebDavStartupTasks() 也只在开关为真时才检查远端，渲染层原来无条件拉列表，
        // 等于让这个设置项形同虚设。需要列表时用「刷新快照列表」手动拉。
        if (next.url && next.checkOnStartup) void refreshSnapshots(next)
      })
      .catch((error: unknown) => {
        // 吞掉的话用户看到的是「什么都没配置」的空白面板，分不清未配置和读取失败。
        if (!cancelled) setNotice(`${t('读取 WebDAV 配置失败，请重试。')}${messageOf(error)}`)
      })
    return () => {
      cancelled = true
    }
  }, [])

  /**
   * 拉一次远端快照列表并重算「远端有更新」。`source` 显式传入（不要读 state）：
   * 保存/推送/删除之后手里已经有新的 config，读 state 会拿到上一次渲染的旧值。
   */
  async function refreshSnapshots(source: WebDavConfigView | null): Promise<void> {
    if (!source?.url) {
      setSnapshots([])
      setRemoteNew(false)
      return
    }
    setSnapshotBusy(true)
    try {
      const items = await bridge.listWebDavSnapshots()
      setSnapshots(items)
      setRemoteNew(remoteHasNewSnapshot(items, source))
    } catch (error) {
      // 空列表看起来就是「远端没有快照」，不说清楚会让人重新推一份。
      setNotice(`${t('读取远端快照列表失败：')}${messageOf(error)}`)
    } finally {
      setSnapshotBusy(false)
    }
  }

  /**
   * 规范化并校验收入的 WebDAV 地址：去空白、去掉尾部斜杠（避免远端路径拼接出 `//`）。
   * `http://` 会让用户名、密码（多为应用专用密码）以 Basic Auth 明文过网，而这份凭据还会落进设置，
   * 因此必须显式确认；其它协议直接拒绝。返回 null 表示用户取消或地址不合法。
   */
  async function normalizeUrl(): Promise<string | null> {
    const trimmed = url.trim().replace(/\/+$/, '')
    if (!trimmed) return ''
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      setNotice(t('WebDAV 地址格式不对，请填写完整的 https:// 开头的地址。'))
      return null
    }
    if (parsed.protocol === 'https:') return trimmed
    if (parsed.protocol !== 'http:') {
      setNotice(t('WebDAV 只支持 http 和 https 地址。'))
      return null
    }
    const confirmed = await confirmDialog({
      title: t('用不加密的 http 连接 WebDAV？'),
      message: t(
        'http 会把用户名和密码以明文形式发到网络上，容易被同一网络里的其他人截获；这份凭据还会保存到本机设置里。只有在确定网络可信时才继续，推荐改用 https。',
      ),
      confirmLabel: t('仍然使用 http'),
      danger: true,
    })
    return confirmed ? trimmed : null
  }

  /** 保存与测试。 */
  async function saveAndTest(): Promise<void> {
    setBusy('test')
    setNotice(null)
    let nextUrl: string | null = null
    try {
      nextUrl = await normalizeUrl()
    } catch {
      nextUrl = null
    }
    if (nextUrl === null) {
      // 地址不合法、协议不支持，或用户在风险确认里取消：放掉 busy，配置保持原样。
      setBusy(null)
      return
    }
    setUrl(nextUrl)
    try {
      const next = await bridge.saveWebDavConfig({
        url: nextUrl,
        username,
        password,
        remotePath,
        autoPushDaily,
        checkOnStartup,
      })
      setConfig(next)
      setPassword('')
      const result = await bridge.testWebDav()
      setNotice(result.message)
      if (result.ok) await refreshSnapshots(next)
    } catch (error) {
      setNotice(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  /** 将本地数据推送到 WebDAV 并显示结果。 */
  async function push(): Promise<void> {
    setBusy('push')
    setNotice(null)
    try {
      const snapshot = notesOnly
        ? await bridge.pushWebDavNotesSnapshot(passphrase)
        : await bridge.pushWebDavSnapshot(passphrase)
      // 主进程推送成功会写 lastPushAt：不重新拉配置，「上次推送」就一直是推送前的时间，
      // 用户会以为没推上去；remoteNew 也按新配置重算（而不是硬置 false）。
      const [items, nextConfig] = await Promise.all([bridge.listWebDavSnapshots(), bridge.getWebDavConfig()])
      setSnapshots(items)
      setConfig(nextConfig)
      setRemoteNew(remoteHasNewSnapshot(items, nextConfig))
      setNotice(`${t('已推送到 WebDAV')}：${snapshot.name}`)
    } catch (error) {
      setNotice(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  /** 检查指定 WebDAV 快照内容。 */
  async function inspect(name: string): Promise<void> {
    setBusy(name)
    setNotice(null)
    try {
      setInspection(await bridge.inspectWebDavSnapshot(name, passphrase))
      setInspectionName(name)
    } catch (error) {
      setNotice(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  /** 合并数据。 */
  async function merge(name: string): Promise<void> {
    setBusy(name)
    setNotice(null)
    setMergeResult(null)
    try {
      const result = await bridge.mergeWebDavSnapshot(name, passphrase, mergePolicy)
      setMergeResult(result)
      const conflict = result.conflictCount > 0 ? ` · ${t('冲突')} ${result.conflictCount}` : ''
      setNotice(
        `${t('已合并')} · ${t('书')} ${result.books} · ${t('章节')} ${result.chapters} · ${t('笔记')} ${result.notes} · ${t('标注')} ${result.annotations} · ${t('书签')} ${result.bookmarks}${conflict}`,
      )
    } catch (error) {
      setNotice(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  /** 从指定 WebDAV 快照拉取数据。 */
  async function pull(name: string): Promise<void> {
    if (busy) return
    // 确认框停留期间就要占住 busy：否则「保存并测试」「推送到 WebDAV」和其它快照行的按钮仍可点击，
    // 会出现「整库被远端快照覆盖」与「推送正在读取本地数据」并发，可能把即将被覆盖的数据推到远端。
    setBusy(name)
    let reloading = false
    try {
      const confirmed = await confirmDialog({
        title: t('从 WebDAV 恢复整库'),
        message: t('恢复会用远端快照覆盖当前的书、笔记和设置。应用会先自动备份当前状态，但本地较新的内容不会自动合并。继续？'),
        confirmLabel: t('恢复'),
        danger: true,
      })
      if (!confirmed) return
      setNotice(null)
      await bridge.pullWebDavSnapshot(name, passphrase)
      // 恢复后的重载交给用户点按钮：原来的 `window.setTimeout(() => location.reload(), 800)`
      // 既没有清定时器，也可能在用户已经切走、正在别处写草稿时把没保存的内容冲掉。
      // 这期间保持 busy（`reloading` 为真时不释放），避免用恢复前的内存状态继续推送/合并。
      reloading = true
      setPendingReload(true)
      setNotice(t('已从 WebDAV 恢复。重新加载应用后才会用上恢复后的数据。'))
    } catch (error) {
      setNotice(messageOf(error))
    } finally {
      if (!reloading) setBusy(null)
    }
  }

  /** 移除条目。 */
  async function remove(name: string): Promise<void> {
    if (busy) return
    // 同上：确认框期间先占住 busy，避免与推送/恢复并发。
    setBusy(name)
    try {
      const confirmed = await confirmDialog({
        title: t('删除远端同步快照'),
        message: t('会从 WebDAV 删除这份快照，删除后无法恢复。继续？'),
        confirmLabel: t('删除'),
        danger: true,
      })
      if (!confirmed) return
      await bridge.deleteWebDavSnapshot(name)
      const items = await bridge.listWebDavSnapshots()
      setSnapshots(items)
      // 删掉的正是「比较」结果对应的快照时，比较面板会继续展示一份已不存在的远端统计。
      if (inspectionName === name) {
        setInspection(null)
        setInspectionName(null)
      }
      // 删掉的若是最新快照，「远端有更新」必须跟着回退，并清掉上一次失败留下的红字
      // （旧提示挂在成功的删除上面，看起来像删除失败）。
      setRemoteNew(remoteHasNewSnapshot(items, config))
      setNotice(null)
    } catch (error) {
      setNotice(messageOf(error))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="form-row settings-advanced">
      <label>{t('WebDAV 同步')}</label>
      <div className="webdav-fields">
        <Field
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://dav.example.com/remote.php/dav/files/me"
          aria-label={t('WebDAV 地址')}
        />
        <Field
          value={remotePath}
          onChange={(event) => setRemotePath(event.target.value)}
          placeholder="ThinRead"
          aria-label={t('WebDAV 目录')}
        />
        <Field
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          placeholder={t('用户名')}
          aria-label={t('WebDAV 用户名')}
          autoComplete="username"
        />
        <Field
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder={config?.hasPassword ? t('已保存密码，留空不修改') : t('密码 / 应用专用密码')}
          aria-label={t('WebDAV 密码')}
          autoComplete="current-password"
        />
      </div>
      <div className="backup-actions">
        <Button type="button" className="ghost-button small" onClick={() => void saveAndTest()} disabled={busy !== null}>
          {busy === 'test' ? t('连接中…') : t('保存并测试')}
        </Button>
        <Button type="button" className="ghost-button small" onClick={() => void push()} disabled={busy !== null || !config?.url}>
          {busy === 'push' ? t('推送中…') : t('推送到 WebDAV')}
        </Button>
        <Button
          type="button"
          className="ghost-button small"
          onClick={() => void refreshSnapshots(config)}
          disabled={busy !== null || snapshotBusy || !config?.url}
        >
          {snapshotBusy ? t('读取中…') : t('刷新快照列表')}
        </Button>
        <Field
          type="password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          placeholder={t('快照加密口令（可选）')}
          aria-label={t('WebDAV 快照口令')}
          autoComplete="new-password"
        />
      </div>
      <div className="backup-actions">
        <Checkbox className="checkbox-label" checked={notesOnly} onChange={(next) => setNotesOnly(next)} label={t('只传笔记库（不含书文件）')} />
        <Checkbox className="checkbox-label" checked={autoPushDaily} onChange={(next) => setAutoPushDaily(next)} label={t('每天自动推送一次笔记库')} />
        <Checkbox className="checkbox-label" checked={checkOnStartup} onChange={(next) => setCheckOnStartup(next)} label={t('启动时检查远端更新')} />
      </div>
      <p className="field-hint">
        {t('WebDAV 适合 Nextcloud、坚果云、群晖等；推送会把整库打包成一份快照，不会实时同步。恢复前会自动做本地安全备份。')}
      </p>
      {config?.lastPushAt ? (
        <p className="field-hint">{`${t('上次推送')}：${fullDateTime(config.lastPushAt)}${config.lastPullAt ? ` · ${t('上次恢复')}：${fullDateTime(config.lastPullAt)}` : ''}`}</p>
      ) : null}
      {remoteNew ? (
        <div className="inline-notice" role="status" aria-live="polite">
          {t('远端有新的同步快照。建议先点「合并笔记」，确认没问题再整库恢复。')}
        </div>
      ) : null}
      {inspection ? (
        <div className="inline-notice" role="status">
          <div>{t('本地')}：{t('笔记')} {inspection.local.notes} · {t('标注')} {inspection.local.annotations} · {t('书签')} {inspection.local.bookmarks} · {t('位置')} {inspection.local.positions}</div>
          <div>{t('远端')}：{t('笔记')} {inspection.remote.notes} · {t('标注')} {inspection.remote.annotations} · {t('书签')} {inspection.remote.bookmarks} · {t('位置')} {inspection.remote.positions}</div>
        </div>
      ) : null}
      <MergePolicySelect value={mergePolicy} onChange={setMergePolicy} disabled={busy !== null} />
      {notice ? <div className="inline-notice" role="status" aria-live="polite">{notice}</div> : null}
      <MergeConflictReport result={mergeResult} />
      {pendingReload ? (
        <div className="backup-actions">
          <Button type="button" className="primary-button small" onClick={() => window.location.reload()}>
            {t('立即重新加载')}
          </Button>
        </div>
      ) : null}
      {snapshots.length > 0 ? (
        <div className="backup-list">
          {snapshots.map((item) => (
            <div key={item.name} className="backup-row">
              <div className="backup-row-main">
                <strong>{fullDateTime(item.createdAt)}</strong>
                <span>
                  {item.notesOnly ? t('笔记库 · 只可合并') : t('整库')}
                  {' · '}
                  {item.encrypted ? t('已加密') : t('未加密')}
                </span>
              </div>
              <div className="backup-row-actions">
                <Button type="button" className="text-button" onClick={() => void inspect(item.name)} disabled={busy !== null}>
                  {t('比较')}
                </Button>
                <Button type="button" className="text-button" onClick={() => void merge(item.name)} disabled={busy !== null}>
                  {t('合并笔记')}
                </Button>
                {item.notesOnly ? null : (
                  <Button type="button" className="text-button" onClick={() => void pull(item.name)} disabled={busy !== null}>
                    {busy === item.name ? t('恢复中…') : t('恢复')}
                  </Button>
                )}
                <Button type="button" className="text-button danger" onClick={() => void remove(item.name)} disabled={busy !== null}>
                  {t('删除')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
