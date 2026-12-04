'use client'

import { useEffect, useState } from 'react'

import { type SettledLine, settledSummaryAction } from '../actions'
import { CARD, CopyButton, SLABEL } from '../ui'

/**
 * What the reviews of this branch settled, at a glance: each point raised
 * (Copilot, a reviewer, this app's review), and how it was settled. The same
 * points go into the "Mục đã chốt" the Git & PR page suggests for the PR
 * description, so Copilot does not raise them again. `refresh` changes when
 * findings change status, to read again.
 */
export function SettledSummary({ itemId, refresh }: { itemId: number; refresh: string }) {
  const [data, setData] = useState<{ lines: SettledLine[]; markdown: string } | null>(null)

  useEffect(() => {
    let live = true
    void settledSummaryAction(itemId).then((d) => live && setData(d))
    return () => {
      live = false
    }
  }, [itemId, refresh])

  if (!data?.lines.length) return null
  return (
    <details className={CARD + ' group !py-2.5'}>
      <summary className="flex cursor-pointer list-none items-center gap-2">
        <span className="text-ink-3 group-open:rotate-90">▸</span>
        <h2 className={SLABEL}>Đã chốt · {data.lines.length} điểm</h2>
        <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">không sửa, đã có lý do — đưa vào mô tả PR để Copilot không nêu lại</span>
        <span onClick={(e) => e.preventDefault()}>
          <CopyButton text={data.markdown} label="Copy mục đã chốt" />
        </span>
      </summary>
      <ul className="mt-2 flex flex-col gap-1.5">
        {data.lines.map((l, i) => (
          <li key={i} className="text-[12.5px] leading-snug text-ink-2">
            <span className="font-medium text-ink">{l.who}</span>: {l.what}
            {l.decision ? (
              <span className="block pl-3 text-ink-3">
                → {l.decision}
                {l.url && (
                  <>
                    {' '}
                    <a href={l.url} target="_blank" rel="noreferrer" className="underline">
                      thread
                    </a>
                  </>
                )}
              </span>
            ) : (
              <span className="text-ink-3"> · giữ nguyên</span>
            )}
          </li>
        ))}
      </ul>
    </details>
  )
}
