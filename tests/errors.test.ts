import assert from 'node:assert/strict'
import test from 'node:test'

import { messageOf } from '../src/lib/errors.js'

test('turns common provider errors into actionable messages', () => {
  assert.match(messageOf(new Error('401 Unauthorized')), /API Key/)
  assert.match(messageOf(new Error('insufficient quota')), /余额|额度/)
  assert.match(messageOf(new Error('model not found')), /模型/)
  assert.match(messageOf(new Error('context length exceeded')), /上下文/)
  assert.match(messageOf(new Error('model does not support image input')), /图片/)
  assert.match(messageOf(new Error('fetch failed')), /网络/)
})

test('maps system-level connection failures to actionable Chinese', () => {
  // 测试连接失败时用户看到的第一句话必须说明「连不上」而不是抛 SDK 英文原文。
  assert.match(messageOf(new Error('connect ECONNREFUSED 127.0.0.1:11434')), /连接失败.*Base URL/s)
  assert.match(messageOf(new Error('getaddrinfo ENOTFOUND api.example.com')), /Base URL|localhost|本地服务/)
  assert.match(messageOf(new Error('connect ETIMEDOUT 1.2.3.4:443')), /连接超时/)
  assert.match(messageOf(new Error('403 Forbidden')), /403/)
  assert.match(messageOf(new Error('429 Too Many Requests')), /429|限流/)
  assert.match(messageOf(new Error('HTTP 503 Service Unavailable')), /5xx|服务端/)
})

test('does not mistake digits inside other numbers or ordinary text for status codes', () => {
  // 「14010ms」「500 页」这类数字串不能被当成 401 / 5xx，否则真实原因会被判反。
  assert.doesNotMatch(messageOf(new Error('timeout after 14010ms')), /403/)
  assert.equal(messageOf(new Error('这一章有 500 页，请稍后')), '这一章有 500 页，请稍后')
  assert.equal(messageOf(new Error('pip install docling failed')), 'pip install docling failed')
})
