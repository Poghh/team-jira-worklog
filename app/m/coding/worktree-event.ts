'use client'

import { useEffect } from 'react'

/** The app rewrote files of a task's worktree (local SDK in / out, a version pinned): views of its changes read them again. */
const EVENT = 'coding:worktree-changed'
export const worktreeChanged = (taskId: number) => window.dispatchEvent(new CustomEvent(EVENT, { detail: taskId }))

export function useOnWorktreeChanged(taskId: number, fn: () => void) {
  useEffect(() => {
    const on = (e: Event) => (e as CustomEvent<number>).detail === taskId && fn()
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [taskId, fn])
}
