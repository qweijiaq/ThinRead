import assert from 'node:assert/strict'
import test from 'node:test'

import { isModelIssueMessage } from '../src/components/TaskCenter.js'

/**
 * 任务中心「失败后能不能给『打开设置』」的判据。
 *
 * 这里锁的是误判方向：给错了比不给更糟——网络断开、磁盘写满、章节被删这些错误
 * 换模型毫无用处，多一个按钮只会把人引到设置里白找一圈。反过来，`messageOf` 已把
 * 鉴权 / 额度 / 上下文 / 限流翻译成中文文案，这些必须命中。
 */

test('模型与计价类失败文案命中', () => {
  const hits = [
    // messageOf 的中文可行动文案
    'API Key 无效或已过期。请打开设置 → 模型服务重新填写，并点「测试连接」。',
    '模型账户余额或额度不足。请到服务商控制台充值/检查额度。',
    '当前模型不可用。请在设置里刷新模型列表，或换一个模型。',
    '本章内容超过模型上下文。请改用「快速」档、缩短章节，或换上下文更大的模型。',
    '请求过于频繁，服务商限流了。稍等一会儿再试，或换一个模型。',
    // 老版本存档里可能还是 SDK 英文原文
    'model not found: gpt-x',
    'Insufficient quota for this account',
    'status: 429 Too Many Requests',
    'HTTP 401 unauthorized',
  ]
  for (const message of hits) {
    assert.equal(isModelIssueMessage(message), true, `应判定为模型相关：${message}`)
  }
})

test('与模型无关的失败不给出设置入口', () => {
  const misses = [
    'connect ECONNREFUSED 127.0.0.1:11434',
    'getaddrinfo ENOTFOUND api.example.com',
    '章节已被删除，无法生成',
    'ENOSPC: no space left on device',
    '权限不足：无法写入文件',
    // 「模态」类 UI 文案里含 model 子串，不能被当成模型问题。
    'the modal stack is empty',
  ]
  for (const message of misses) {
    assert.equal(isModelIssueMessage(message), false, `不应判定为模型相关：${message}`)
  }
})
