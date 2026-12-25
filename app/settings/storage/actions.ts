'use server'

import { type AutoClean, type Holder, type MoveJob, type StorageReport, autoClean, freshReport, moveJob, startMoveAll, cleanItem, runAutoClean, setAutoClean, driveHolders, driveOf, ejectDrive, lastReport, measuring, startMeasure } from '@/lib/storage'

export interface StorageView {
  report: StorageReport | null
  auto: AutoClean
  /** When the measuring now under way started (ms); 0 = none. */
  measuring: number
  /** Worktrees being moved to the folder now set (or the last such run). */
  move: MoveJob | null
}

export async function storageViewAction(): Promise<StorageView> {
  return { report: await freshReport(), measuring: measuring(), auto: autoClean(), move: moveJob() }
}

export async function measureAction(): Promise<StorageView> {
  startMeasure()
  return { report: lastReport(), measuring: measuring(), auto: autoClean(), move: moveJob() }
}

export async function cleanAction(id: string): Promise<StorageView & { ok: boolean; message: string }> {
  const r = await cleanItem(id)
  return { ...r, report: lastReport(), measuring: measuring(), auto: autoClean(), move: moveJob() }
}

export interface EjectCheck {
  name: string
  /** Agents paused for it (this call or before). */
  paused: boolean
  stopped: string[]
  holders: Holder[]
  message: string
}

/**
 * Before unplugging the drive with the worktrees: every agent paused (unless already), then who still has a file
 * open there — the app's builds / agents stop with the pause; another app (Xcode, a Terminal in a worktree…) the user
 * closes. Stays paused while the drive is in; once it is out, plugging it back resumes by itself.
 */
export async function prepareEjectAction(): Promise<EjectCheck> {
  const { getCodingConfig } = await import('@/lib/modules/coding/config')
  const { pauseEverything, pauseState } = await import('@/lib/pause')
  const d = driveOf(getCodingConfig().worktreeRoot)
  if (!d.name) return { name: '', paused: false, stopped: [], holders: [], message: 'Thư mục worktree đang ở ổ của máy, không phải ổ rời.' }
  if (!d.mounted) return { name: d.name, paused: !!pauseState(), stopped: [], holders: [], message: `Ổ «${d.name}» không còn cắm.` }
  let stopped: string[] = []
  if (!pauseState()) stopped = await pauseEverything({ reason: `Chuẩn bị rút ổ «${d.name}» — rút xong, cắm lại thì app tự chạy tiếp.`, auto: 'eject' })
  // A build stopped with the pause takes a moment to let go of its files.
  if (stopped.length) await new Promise((r) => setTimeout(r, 2500))
  const holders = await driveHolders(d.name)
  return { name: d.name, paused: true, stopped, holders, message: holders.length ? '' : `Không còn gì mở file trên ổ «${d.name}».` }
}

export async function ejectAction(): Promise<EjectCheck> {
  const c = await prepareEjectAction()
  if (!c.name || c.holders.length) return c
  const r = await ejectDrive(c.name)
  // Ejected: it is out now — plugged back, the app carries on by itself even if no tick saw it gone (a quick replug,
  // a long tick).
  if (r.ok) {
    const { pauseState, setPauseState } = await import('@/lib/pause')
    const p = pauseState()
    if (p?.auto === 'eject') setPauseState({ ...p, auto: 'drive', reason: `Ổ «${c.name}» đã tháo — cắm lại thì app tự chạy tiếp.` })
  }
  return { ...c, holders: r.ok ? [] : await driveHolders(c.name), message: r.message }
}

export async function setAutoCleanAction(patch: { on?: boolean; minFreeGb?: number }): Promise<StorageView> {
  setAutoClean({ ...(patch.on !== undefined ? { on: patch.on } : {}), ...(patch.minFreeGb ? { minFreeGb: Math.max(5, Math.min(500, Math.round(patch.minFreeGb))) } : {}) })
  return { report: lastReport(), measuring: measuring(), auto: autoClean(), move: moveJob() }
}

export async function autoCleanNowAction(): Promise<StorageView & { message: string }> {
  const r = await runAutoClean()
  const GB = 1024 ** 3
  return { report: lastReport(), measuring: measuring(), auto: autoClean(), move: moveJob(), message: r.items.length ? `Đã dọn ${r.items.length} mục, khoảng ${(r.bytes / GB).toFixed(1)} GB.${r.failed.length ? ` Không dọn được: ${r.failed.join(' · ')}` : ''}` : 'Không có mục nào «Dọn được ngay».' }
}

export async function moveAllAction(): Promise<StorageView & { message: string }> {
  const message = await startMoveAll()
  return { report: lastReport(), measuring: measuring(), auto: autoClean(), move: moveJob(), message }
}
