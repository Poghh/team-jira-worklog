'use server'

import { type StorageReport, cleanItem, lastReport, measuring, startMeasure } from '@/lib/storage'

export interface StorageView {
  report: StorageReport | null
  /** When the measuring now under way started (ms); 0 = none. */
  measuring: number
}

export async function storageViewAction(): Promise<StorageView> {
  return { report: lastReport(), measuring: measuring() }
}

export async function measureAction(): Promise<StorageView> {
  startMeasure()
  return { report: lastReport(), measuring: measuring() }
}

export async function cleanAction(id: string): Promise<StorageView & { ok: boolean; message: string }> {
  const r = await cleanItem(id)
  return { ...r, report: lastReport(), measuring: measuring() }
}
