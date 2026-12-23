import { connection } from 'next/server'

import { autoClean, freshReport, measuring, moveJob } from '@/lib/storage'

import { StorageManager } from './storage-view'

export default async function StoragePage() {
  await connection()
  return (
    <>
      <header className="mb-4">
        <div className="font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3">Settings · dung lượng ổ đĩa</div>
        <h1 className="text-xl font-semibold tracking-tight">Dung lượng</h1>
      </header>
      <StorageManager initial={{ report: await freshReport(), measuring: measuring(), auto: autoClean(), move: moveJob() }} />
    </>
  )
}
