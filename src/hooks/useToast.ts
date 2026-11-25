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

const PLAIN_MS = 5200
const ACTION_MS = 9000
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
      // 可撤销提示还在显示时，普通信息提示排队；错误提示仍然立即显示。
      if (state.current?.action && next?.kind === 'info' && !next.action) {
        return { current: state.current, pending: [...state.pending, next].slice(-PENDING_LIMIT) }
      }
      // 替换或关闭当前提示时，排队中的提示已经失去上下文，直接丢掉。
      return { current: next, pending: [] }
    })
  }, [])

  const current = queue.current
  useEffect(() => {
    if (!current) return
    const timer = window.setTimeout(() => {
      setQueue((state) => {
        const [queued, ...rest] = state.pending
        return { current: queued ?? null, pending: rest }
      })
    }, current.action ? ACTION_MS : PLAIN_MS)
    return () => window.clearTimeout(timer)
  }, [current])

  return [toast, setToast]
}
