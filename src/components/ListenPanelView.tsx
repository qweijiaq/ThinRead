import { AudioPlayer, Button, TextArea } from './Controls.js'
import { Checkbox } from './Checkbox.js'
import { CloseIcon } from './Icon.js'
import type { ListenSegment } from '../lib/listen-script.js'

import {  type JSX } from 'react'

import { PODCAST_PUBLISH_PLATFORMS } from '../../shared/types.js'





import { t } from '../lib/i18n.js'
import {  parseListenScript } from '../lib/listen-script.js'




import { EmptyState } from './EmptyState.js'
import { PublicationRecordPanel } from './PublishDialog.js'
import { Select } from './Select.js'
import { 
  listenSourceText,
  podcastScriptIssues } from '../lib/listen-utils.js'












export type { PodcastTurnRange } from '../lib/listen-utils.js'
/** 渲染听读面板视图组件。 */
export function ListenPanelView({ vm }: { vm: Record<string, any> }): JSX.Element {
  const { aName, activeTitle, anchorId, audioLoading, audioSaved, bName, bookAudioBusy, cancelFullAudio, changeVoice, configured, currentRef, demo, dialogRef, dialogue, draft, editing, epIndex, episodes, error, exportProgress, exportRunAudio, exporting, fullAudioBase64, fullAudioDuration, fullAudioMp3Base64, fullAudioUrl, gapSeconds, generateBookPodcastAudio, generateFullAudio, index, jump, linkPublicationFile, model, notice, onClose, onPodcastWholeBook, overlayClose, paused, playing, podcastCtx, prefetch, qwenConfigured, regenBusy, regenerateTurn, saveDraft, saveFullAudio, saveFullAudioMp3, segments, setDraft, setEditing, setEpIndex, setGapSeconds, setMinimized, setNotice, setPrefetch, setSleepMinutes, setSpeed, sleepMinutes, speed, startEditing, systemAvailable, toggle, truncated, ttsStatus, voiceA, voiceB, voiceOptions } = vm
  return (
    <div className="listen-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="listen-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t('听读')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="listen-head">
          <div>
            <h2>{dialogue ? t('双人播客') : t('听读')}</h2>
            <p>{activeTitle}</p>
          </div>
          {podcastCtx && episodes && episodes.length > 1 ? (
            <div className="listen-episode-bar">
              <span>{t('选集')}</span>
              <Select
                className="listen-speed"
                value={String(Math.min(epIndex, episodes.length - 1))}
                onChange={(value) => setEpIndex(Number(value) || 0)}
                ariaLabel={t('选择播客集')}
                options={episodes.map((item: { title: string }, itemIndex: number) => ({ value: String(itemIndex), label: `${itemIndex + 1}. ${item.title}` }))}
              />
            </div>
          ) : null}
          <div className="listen-controls">
            <Button type="button" className="ghost-button small" onClick={() => jump(index - 1)} disabled={index === 0}>
              {t('上一句')}
            </Button>
            <Button
              type="button"
              className="primary-button small"
              onClick={() => void toggle()}
              disabled={!configured || segments.length === 0}
              title={configured ? undefined : t('还没有可用的语音合成：配置千问 TTS Key，或使用 macOS 内置语音。')}
            >
              {audioLoading ? t('生成中…') : !playing ? t('播放') : paused ? t('继续') : t('暂停')}
            </Button>
            <Button
              type="button"
              className="ghost-button small"
              onClick={() => jump(index + 1)}
              disabled={index >= segments.length - 1}
            >
              {t('下一句')}
            </Button>
            <Select
              className="listen-speed"
              value={String(speed)}
              onChange={(value) => setSpeed(Number(value))}
              ariaLabel={t('语速')}
              options={[
                { value: '0.8', label: '0.8×' },
                { value: '1', label: '1×' },
                { value: '1.2', label: '1.2×' },
                { value: '1.5', label: '1.5×' },
              ]}
            />
            <Checkbox className="listen-prefetch" checked={prefetch} onChange={(next) => {
                  setPrefetch(next)
                  try {
                    localStorage.setItem('reading-notes-tts-prefetch', next ? 'on' : 'off')
                  } catch {
                    // 忽略。
                  }
                }} label={t('预取下一句')} />
            <span className="listen-timer">
              <span className="listen-timer-label">{t('定时')}</span>
              <Select
                className="listen-speed"
                value={String(sleepMinutes)}
                onChange={(value) => {
                  const next = Number(value)
                  setSleepMinutes(Number.isFinite(next) ? next : 0)
                  setNotice(next > 0 ? `${t('定时')} ${next} ${t('分钟')}` : null)
                }}
                ariaLabel={t('睡眠定时')}
                options={[
                  { value: '0', label: t('关闭') },
                  { value: '15', label: `15 ${t('分钟')}` },
                  { value: '30', label: `30 ${t('分钟')}` },
                  { value: '60', label: `60 ${t('分钟')}` },
                ]}
              />
            </span>
            <Button type="button" className="icon-button" onClick={() => setMinimized(true)} aria-label={t('最小化')}>
              –
            </Button>
            <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
              <CloseIcon />
            </Button>
          </div>
        </div>

        <div className="listen-engine-bar">
          <label>
            <span>{t('语音模型')}</span>
            <span className="listen-engine-name">{model}</span>
          </label>
          <label>
            <span>{t('A 音色')}</span>
            <Select
              className="listen-voice-select"
              value={voiceA}
              onChange={(value) => changeVoice('a', value)}
              ariaLabel={t('A 音色')}
              options={voiceOptions}
            />
          </label>
          <label>
            <span>{t('B 音色')}</span>
            <Select
              className="listen-voice-select"
              value={voiceB}
              onChange={(value) => changeVoice('b', value)}
              ariaLabel={t('B 音色')}
              options={voiceOptions}
            />
          </label>
          <span className="listen-engine-hint">
            {qwenConfigured
              ? t('千问 TTS · 阿里云百炼 · 按字符计费，文本会发送到该服务。')
              : systemAvailable
                ? t('使用 macOS 内置语音，完全在本机合成，不产生费用。')
                : demo
                  ? t('演示模式不包含语音合成；配置千问 TTS Key 后即可使用。')
                  : t('千问 TTS 还没有配置；请到右上角设置填写 Key，或先配置阿里云百炼主 Key。')}
          </span>
          <span className="listen-engine-hint">{t('更改 A/B 音色会保存为默认音色。')}</span>
        </div>

        <div className="listen-full-audio">
          <div className="listen-full-audio-head">
            <div>
              <strong>{t('整章音频')}</strong>
              <span>{t('一次生成并导出 WAV 或 MP3，适合播客或离线收听；播放速度只影响试听。')}</span>
            </div>
            <div className="listen-full-audio-actions">
              <label className="listen-gap-control">
                <span>{t('段落间隔')}</span>
                <Select
                  className="listen-gap"
                  value={String(gapSeconds)}
                  onChange={(value) => setGapSeconds(Number(value))}
                  ariaLabel={t('段落间隔')}
                  options={[
                    { value: '0', label: t('无间隔') },
                    { value: '0.5', label: `0.5 ${t('秒')}` },
                    { value: '1', label: `1 ${t('秒')}` },
                  ]}
                />
              </label>
              {exporting ? (
                <Button type="button" className="ghost-button small" onClick={cancelFullAudio}>
                  {t('取消')}
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    className="ghost-button small"
                    onClick={() => void generateFullAudio()}
                    disabled={segments.length === 0 || !configured || (bookAudioBusy ? true : exporting)}
                    title={!configured ? t('还没有可用的语音合成') : undefined}
                  >
                    {t('生成整章音频')}
                  </Button>
                  {episodes && episodes.length > 1 && !exporting ? (
                    <Button
                      type="button"
                      className="ghost-button small"
                      onClick={() => void generateBookPodcastAudio()}
                      disabled={bookAudioBusy || !qwenConfigured}
                    >
                      {bookAudioBusy ? t('生成中…') : t('整本打包导出')}
                    </Button>
                  ) : null}
                  {podcastCtx?.run?.mode === 'script-audio' && !exporting && !bookAudioBusy ? (
                    <>
                      <Button
                        type="button"
                        className="text-button"
                        onClick={() => void exportRunAudio(podcastCtx.chapterId)}
                      >
                        {t('导出本集 MP3')}
                      </Button>
                      <Button type="button" className="text-button" onClick={() => void exportRunAudio('book')}>
                        {t('导出整本 MP3')}
                      </Button>
                    </>
                  ) : null}
                </>
              )}
              {fullAudioUrl && fullAudioBase64 ? (
                <Button type="button" className="ghost-button small" onClick={() => void saveFullAudio()}>
                  {t('保存 WAV')}
                </Button>
              ) : null}
              {fullAudioMp3Base64 ? (
                <Button type="button" className="ghost-button small" onClick={() => void saveFullAudioMp3()}>
                  {t('保存 MP3')}
                </Button>
              ) : null}
            </div>
          </div>
          {exporting ? (
            <div className="listen-full-audio-progress" role="status" aria-live="polite">
              <span>{t('正在生成')} {exportProgress} / {segments.length} {t('段')}</span>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${segments.length ? (exportProgress / segments.length) * 100 : 0}%` }} />
              </div>
            </div>
          ) : null}
          {fullAudioUrl ? (
            <AudioPlayer key={fullAudioUrl} src={fullAudioUrl} />
          ) : null}
          {fullAudioDuration > 0 ? <span className="listen-full-audio-meta">{t('约')} {Math.ceil(fullAudioDuration / 60)} {t('分钟')}</span> : null}
          {audioSaved ? (
            <PublicationRecordPanel
              contentId={anchorId}
              itemTitle={activeTitle}
              preferredPlatforms={PODCAST_PUBLISH_PLATFORMS}
              onRecorded={(publication) => void linkPublicationFile(publication)}
            />
          ) : null}
        </div>

        {ttsStatus && !configured ? (
          <div className="listen-engine-setup">
            <strong>{t('千问 TTS 还没有配置')}</strong>
            <p>
              {t('请打开右上角设置，在「千问 TTS（阿里云百炼）」里填写 Key；如果主模型已经选了阿里云百炼，Key 留空即可复用。文本会发送到该服务，按字符计费。')}
            </p>
          </div>
        ) : null}

        {truncated ? (
          <div className="inline-notice" role="status">
            {t('这一章正文超过 5 万字，听读与整章音频只覆盖前 5 万字。')}
          </div>
        ) : null}
        {notice ? <div className="inline-notice" role="status">{notice}</div> : null}
        {error ? <div className="inline-error" role="alert">{error}</div> : null}

        {podcastCtx ? (
          <div className="listen-podcast-actions">
            <Button type="button" className="text-button" onClick={startEditing} disabled={editing}>
              {editing ? t('编辑中…') : t('编辑脚本')}
            </Button>
            {onPodcastWholeBook ? (
              <Button type="button" className="text-button" onClick={onPodcastWholeBook}>
                {t('整本书播客化')}
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="listen-body">
          {editing ? (
            <div className="listen-script-edit">
              <TextArea
                className="listen-script-textarea"
                value={draft}
                rows={16}
                onChange={(event) => setDraft(event.target.value)}
                aria-label={t('编辑播客脚本')}
              />
              {podcastScriptIssues(draft, parseListenScript(listenSourceText(draft).text).length).map((issue) => (
                <p key={issue} className="listen-script-issue">
                  {issue}
                </p>
              ))}
              <div className="listen-script-edit-actions">
                <Button type="button" className="primary-button small" onClick={() => void saveDraft()}>
                  {t('保存脚本')}
                </Button>
                <Button type="button" className="ghost-button small" onClick={() => setEditing(false)}>
                  {t('取消')}
                </Button>
              </div>
            </div>
          ) : segments.length === 0 ? (
            <EmptyState className="listen-empty" hint={t('这一章没有可朗读的文字。')} />
          ) : (
            segments.map((segment: ListenSegment, segmentIndex: number) => {
              const isTurnEnd =
                dialogue &&
                podcastCtx &&
                (segmentIndex === segments.length - 1 || segments[segmentIndex + 1]?.speaker !== segment.speaker)
              return (
                <div className={`listen-sentence-row${segmentIndex === index ? ' is-current' : ''}`} key={segmentIndex}>
                  <Button
                    ref={segmentIndex === index ? currentRef : undefined}
                    type="button"
                    className={`listen-sentence${segmentIndex === index ? ' is-current' : ''}`}
                    onClick={() => jump(segmentIndex)}
                  >
                    {segment.speaker ? (
                      <span className={`listen-speaker speaker-${segment.speaker.toLowerCase()}`}>{segment.speaker}</span>
                    ) : null}
                    <span className="listen-sentence-text">{segment.text}</span>
                  </Button>
                  {isTurnEnd ? (
                    <Button
                      type="button"
                      className="listen-turn-regen text-button"
                      disabled={regenBusy !== null}
                      title={t('只重写这一段对白并重新合成这一段音频，其余段复用缓存')}
                      onClick={() => void regenerateTurn(segmentIndex)}
                    >
                      {regenBusy !== null ? t('重做中…') : t('重新生成此段')}
                    </Button>
                  ) : null}
                </div>
              )
            })
          )}
        </div>
        <p className="listen-foot">
          {`${t('千问 TTS')} · ${model} · A ${aName} · B ${bName}`}
          {' · '}{t('点击任意一句从这里开始')} · {index + 1}/{segments.length}
        </p>
      </div>
    </div>
  )
}
