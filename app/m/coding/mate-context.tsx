'use client'

import type { MateOp } from '@/lib/modules/coding/mate-testing-model'
import Link from 'next/link'
import { createContext, useContext } from 'react'

import { askToolAction, caseAgentAction, mateRequestAction, removeDebugAction, retestCasesAction, sdkJobAction, setCaseAction } from './actions'

/** Set around a teammate's list: the ids in it are their machine's, never this one's. */
export const MateScope = createContext<{ featureId: number; member: string } | null>(null)

export const useMate = () => useContext(MateScope)?.member ?? ''

/** A link by task id: means nothing on another machine, so a teammate's list shows `plain` (or nothing) instead. */
export function OwnLink({ plain = null, ...p }: React.ComponentProps<typeof Link> & { plain?: React.ReactNode }) {
  return useMate() ? plain : <Link {...p} />
}

/** The buttons of step Testing: done here, or sent to the machine the task is on. */
export function useCaseActs() {
  const mate = useContext(MateScope)
  if (!mate) return { setCase: setCaseAction, askAgent: caseAgentAction, askTool: askToolAction, retest: retestCasesAction, sdkTest: (taskId: number) => sdkJobAction(taskId, 'testAll'), debugOff: removeDebugAction }
  const send = (taskId: number, op: MateOp): Promise<{ ok: boolean; message: string; asked?: boolean }> => mateRequestAction(mate.featureId, mate.member, taskId, op)
  return {
    setCase: async (taskId: number, caseId: string, status: 'pass' | 'fail' | 'skip' | null, note = '') => ({ ...(await send(taskId, { kind: 'set', caseId, status, note })), asked: true }),
    askAgent: (taskId: number, caseId: string, ask: 'log' | 'debug' | 'detail' | 'guide' | 'rewrite', to?: number, note = '') => send(taskId, { kind: 'agent', caseId, ask, note, ...(to ? { to } : {}) }),
    askTool: (taskId: number, caseIds: string[], note: string, slug = '') => send(taskId, { kind: 'tool', caseIds, note, slug }),
    retest: (taskId: number) => send(taskId, { kind: 'retest' }),
    sdkTest: (taskId: number) => send(taskId, { kind: 'sdkTest' }),
    debugOff: (taskId: number) => send(taskId, { kind: 'debugOff' }),
  }
}
