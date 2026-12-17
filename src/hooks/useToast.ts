import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'

export interface ToastAction {
  label: string
  onClick(): void
}

export interface ToastState {
  kind: 'error' | 'info'
  text: string
  action?: ToastAction
}

export const TOAST_PLAIN_MS = 5200
export const TOAST_ACTION_MS = 9000
/** 排队上限：超出后丢弃最早排队的提示（而不是丢掉刚发生的那一条）。 */
const PENDING_LIMIT = 4

/**
 * 提示队列：当前提示和排队提示放在同一个 state 里，
 * 入队完全由 setState 的 updater 决定，不再在 updater 里改 ref
 * （StrictMode 双调用会把同一条提示排两次）。
 */
interface ToastQueue {
  current: ToastState | null
  pending: ToastState[]
}

/**
 * 排队规则（唯一一份）：可撤销提示还在显示时，普通信息提示只排队、不顶掉它；
 * 错误提示仍然会立刻抢占。
 *
 * 定时器到点弹下一条也走这里定义的同一个判定，`action` 提示不会被后来的普通提示挤掉
 * 这条不变量只有一处实现。
 */
function shouldQueueBehind(current: ToastState | null, next: ToastState | null): next is ToastState {
  return Boolean(current?.action) && next?.kind === 'info' && !next.action
}

/** 入队并执行丢弃策略：超出 `PENDING_LIMIT` 时丢掉最早的排队提示。 */
function enqueue(pending: ToastState[], next: ToastState): ToastState[] {
  return [...pending, next].slice(-PENDING_LIMIT)
}

/**
 * 当前提示到点：把排队里的下一条顶上来，其余继续排队。
 * 这里不需要再跑 `shouldQueueBehind`——只看「当前是否有可撤销提示」的那条规则在
 * `current` 为 null 时恒为 false，排队项一定直接成为当前提示。
 */
function advanceQueue(state: ToastQueue): ToastQueue {
  const [queued, ...rest] = state.pending
  return { current: queued ?? null, pending: rest }
}

/**
 * 全局提示条：负责自动消失的计时。单独抽出来，App 里只保留展示和触发。
 * 可撤销提示不会被普通信息提示顶掉；普通提示会排在它消失后再显示。
 * 当前提示被关闭或被抢占时，排队里的过期提示一并丢弃，避免稍后突然弹出。
 */
export function useToast(): [ToastState | null, Dispatch<SetStateAction<ToastState | null>>] {
  const [queue, setQueue] = useState<ToastQueue>({ current: null, pending: [] })
  const toast = queue.current

  const setToast = useCallback<Dispatch<SetStateAction<ToastState | null>>>((value) => {
    setQueue((state) => {
      const next = typeof value === 'function' ? value(state.current) : value
      if (next === state.current) return state
      // 规则见 `shouldQueueBehind` / `enqueue`：排队判定与丢弃策略只此一份。
      if (shouldQueueBehind(state.current, next)) {
        return { current: state.current, pending: enqueue(state.pending, next) }
      }
      // 替换或关闭当前提示时，排队中的提示已经失去上下文，直接丢掉。
      return { current: next, pending: [] }
    })
  }, [])

  const current = queue.current
  useEffect(() => {
    if (!current) return
    // 到点推进也交给同一个 state updater（`advanceQueue`），不再另写一遍弹出逻辑。
    const timer = window.setTimeout(() => setQueue(advanceQueue), current.action ? TOAST_ACTION_MS : TOAST_PLAIN_MS)
    return () => window.clearTimeout(timer)
  }, [current])

  return [toast, setToast]
}
