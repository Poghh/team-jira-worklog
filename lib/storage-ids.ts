/** Shared by the Storage page (client) and lib/storage (server). */
import type { OutsidePart, StorageItem } from './storage'

export type { OutsidePart, StorageItem }

/** Every read-only worktree that can go now (not the «So với master» ones: the user made those). */
export const ALL_READONLY = 'all:readonly'

export type Advice = 'now' | 'later' | 'locked' | 'view'

/** Where an item stands for the user: clean now, better later, cannot now, or not the app's (only shown). */
export const adviceOf = (it: StorageItem): Advice => (!it.action ? (it.locked && it.group !== 'outside' ? 'locked' : 'view') : it.locked ? 'locked' : it.later ? 'later' : 'now')

export const ADVICE: Record<Advice, { label: string; dot: string; chip: string }> = {
  now: { label: 'Dọn được ngay', dot: 'bg-good', chip: 'bg-good-soft text-good' },
  later: { label: 'Chưa nên dọn', dot: 'bg-warn', chip: 'bg-warn-soft text-warn' },
  locked: { label: 'Đang khoá', dot: 'bg-ink-3', chip: 'bg-surface-2 text-ink-3' },
  view: { label: 'Ngoài app (chỉ xem)', dot: 'bg-line-strong', chip: 'bg-surface-2 text-ink-3' },
}
