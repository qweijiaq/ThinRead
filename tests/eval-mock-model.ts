import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { installFetchReplay, uninstallFetchReplay } from '../electron/ai/replay.js'
import type { ModelConfig } from '../electron/ai/provider.js'

/**
 * B5 评测 fixture 的共用「假模型」设施（零真实调用）：
 * - startMockModel：本地 HTTP 服务，按请求 prompt 分派固定响应，并记录收到的 prompt；
 * - recordThenReplay：先用录制模式跑一轮（响应来自 mock），关服后再用
 *   electron/ai/replay.ts 的回放模式跑第二轮——第二轮完全离线，评测断言以回放轮为准。
 */

export function completion(content: string): string {
  return JSON.stringify({
    id: 'chatcmpl-eval',
    object: 'chat.completion',
    created: 1_700_000_000,
    model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
  })
}

/** 从 OpenAI-compatible 请求体里抽出全部文本 prompt（string 或 parts 数组都兼容）。 */
export function promptOfRequestBody(rawBody: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    return rawBody
  }
  const messages = (parsed as { messages?: unknown }).messages
  if (!Array.isArray(messages)) return rawBody
  const texts: string[] = []
  for (const message of messages) {
    const content = (message as { content?: unknown })?.content
    if (typeof content === 'string') texts.push(content)
    else if (Array.isArray(content)) {
      for (const part of content) {
        if (typeof part === 'string') texts.push(part)
        else if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          texts.push((part as { text: string }).text)
        }
      }
    }
  }
  return texts.join('\n')
}

export interface MockModel {
  port: number
  baseUrl: string
  config: ModelConfig
  /** 每个收到的请求的完整 prompt（含未命中分派表的请求），按到达顺序。 */
  prompts: string[]
  /** 分派未命中（返回 400）的请求数。 */
  unhandled: number
  close(): Promise<void>
}

/**
 * 起一个按 prompt 分派的假模型服务。handler 返回 null（或识别不出步骤）时回 400——
 * 评测里「步骤名变化」必须显式暴露，不能静默走 fallback 路径让指标失真。
 */
export async function startMockModel(
  handler: (prompt: string, body: string) => { status?: number; content: string } | null,
): Promise<MockModel> {
  const prompts: string[] = []
  const state = { unhandled: 0 }
  const server = http.createServer((request, response) => {
    let rawBody = ''
    request.on('data', (chunk) => (rawBody += chunk))
    request.on('end', () => {
      const prompt = promptOfRequestBody(rawBody)
      prompts.push(prompt)
      const handled = handler(prompt, rawBody)
      if (!handled) {
        state.unhandled += 1
        response.writeHead(400, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'mock: unhandled prompt' } }))
        return
      }
      response.writeHead(handled.status ?? 200, { 'content-type': 'application/json' })
      response.end(completion(handled.content))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const baseUrl = `http://127.0.0.1:${port}/v1`
  return {
    port,
    baseUrl,
    config: { provider: 'openai', baseUrl, model: 'mock-model', apiKey: 'test-key' },
    prompts,
    get unhandled() {
      return state.unhandled
    },
    close: () =>
      new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  }
}

export function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

export async function removeTempDir(dir: string): Promise<void> {
  await fs.promises.rm(dir, { recursive: true, force: true })
}

/**
 * 「录制 → 回放」两段跑：第一轮打到 mockServer（同时写入 recordDir），
 * 第二轮关闭服务、只用回放目录。断言应针对第二轮结果——
 * CI 没有任何真实网络调用，形状与 `pnpm eval:real` 的回放语义一致。
 *
 * 前提：请求体完全确定（无跨段时序耦合），否则不同轮会哈希出不同 key。
 * 读薄链路 condense prompt 带「段间衔接」的上一块尾部（并行 worker 下有时序耦合），
 * 所以 notes 评测直接用 mock 服务跑单轮，不走这里。
 */
export async function recordThenReplay<T>(opts: {
  recordDir: string
  /** 两轮之间执行（典型：关闭 mock 服务），保证第二轮只能靠回放。 */
  afterRecord?: () => Promise<void>
  runOnce: () => Promise<T>
}): Promise<{ recorded: T; replayed: T; replayPrompts: string[] }> {
  installFetchReplay({ recordDir: opts.recordDir })
  const recorded = await opts.runOnce()
  uninstallFetchReplay()
  if (opts.afterRecord) await opts.afterRecord()

  installFetchReplay({ replayDir: opts.recordDir })
  const replayFetch = globalThis.fetch
  const replayPrompts: string[] = []
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const body = typeof init?.body === 'string' ? init.body : ''
    replayPrompts.push(promptOfRequestBody(body))
    return replayFetch(input, init)
  }) as typeof globalThis.fetch
  try {
    const replayed = await opts.runOnce()
    return { recorded, replayed, replayPrompts }
  } finally {
    globalThis.fetch = replayFetch
    uninstallFetchReplay()
  }
}
