import type { z } from 'zod'

import { logErrorEvent } from '../logger.js'

/**
 * zod 默认文案是英文，只有 schema 作者显式写过中文的地方才是给人看的文案
 * （例如「正文超过 1000 万字上限」）。据此把「技术细节」与「可展示文案」分开。
 */
const HUMAN_MESSAGE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/

/** zod 默认英文文案的本地化兜底：只说哪个约束没过，不带字段名/下标/枚举取值。 */
const ISSUE_FALLBACK_MESSAGES: Partial<Record<z.ZodIssueCode, string>> = {
  invalid_type: '参数类型不正确',
  invalid_literal: '参数取值不受支持',
  invalid_union: '参数结构不正确',
  invalid_union_discriminator: '参数结构不正确',
  invalid_enum_value: '参数取值不在允许范围内',
  unrecognized_keys: '参数包含多余的字段',
  invalid_arguments: '参数结构不正确',
  invalid_return_type: '参数结构不正确',
  invalid_date: '日期格式不正确',
  invalid_string: '参数格式不正确',
  too_small: '参数小于允许范围',
  too_big: '参数超过允许上限',
  invalid_intersection_types: '参数结构不正确',
  not_multiple_of: '参数必须是整数倍',
  not_finite: '参数必须是有限数值',
  custom: '参数不符合要求',
}

const DEFAULT_ISSUE_MESSAGE = '参数不符合要求'

/** 只返回可以安全展示给用户的文案；字段路径、下标、原始英文消息都不外泄。 */
function renderableIssueMessage(issue: z.ZodIssue | undefined): string {
  if (!issue) return DEFAULT_ISSUE_MESSAGE
  if (HUMAN_MESSAGE.test(issue.message)) return issue.message
  return ISSUE_FALLBACK_MESSAGES[issue.code] ?? DEFAULT_ISSUE_MESSAGE
}

/** 诊断用：路径 + 错误码 + zod 原始消息，只进日志。 */
function issueDetail(issue: z.ZodIssue): string {
  return `${issue.path.join('.') || 'args'} ${issue.code}: ${issue.message}`
}

/**
 * 校验一组 IPC 参数；失败时写日志并抛出可读错误，不把原始 zod 错误抛给渲染层。
 *
 * 第二、三个类型参数必须写出来：zod 的 `ZodEffects`（`.transform()`，schema 里用来把
 * 渲染层透传的 `null` 归一化成 `undefined`）同时带 Output 与 Input 两个类型位，
 * 只写 `z.ZodType<T>` 时 TS 会从 Input 位推断，`T` 变成含 `null` 的入参类型，
 * handler 拿到的就不再是校验归一化后的值。`Input = any` 强制 T 只从 Output 位推断。
 */
export function parseIpc<T>(channel: string, schema: z.ZodType<T, z.ZodTypeDef, any>, args: unknown[]): T {
  const parsed = schema.safeParse(args)
  if (parsed.success) return parsed.data
  const issues = parsed.error.issues
  const head = issues[0]
  const more = issues.length > 1 ? `（另有 ${issues.length - 1} 处）` : ''
  logErrorEvent('ipc:invalid-args', `${channel} ${head ? issueDetail(head) : '无 issue'}${more}`)
  throw new Error(`参数无效：${renderableIssueMessage(head)}`)
}
