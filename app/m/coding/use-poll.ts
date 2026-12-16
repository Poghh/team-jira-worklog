'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useTransition } from 'react'

/*
 * Pages that follow an agent re-read themselves from the server every few seconds. A plain
 * setInterval(router.refresh) piles refreshes up when the page takes longer than the interval
 * to render, and a click on a link waits behind all of them — the link looks dead. Here a page
 * refreshes only after the last refresh (from any poller on the page) has finished, and not at
 * all once the user has clicked a link away.
 */

/** When the refresh in flight started (0: none); stale after 30 s, so a poller unmounted mid-refresh does not hold the others. */
let inflight = 0
let leavingAt = 0

if (typeof document !== 'undefined') {
  document.addEventListener(
    'click',
    (e) => {
      const a = (e.target as Element | null)?.closest?.('a[href]')
      if (a && a.getAttribute('href')?.startsWith('/') && a.getAttribute('target') !== '_blank') leavingAt = Date.now()
    },
    true,
  )
}

/** Re-read the page from the server every `ms` while `on`, one refresh at a time. */
export function usePoll(on: boolean, ms: number) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const mine = useRef(false)
  useEffect(() => {
    if (pending || !mine.current) return
    mine.current = false
    inflight = 0
  }, [pending])
  useEffect(() => {
    if (!on || pending) return
    let id: ReturnType<typeof setTimeout>
    const tick = () => {
      const busy = inflight && Date.now() - inflight < 30_000
      if (busy || document.visibilityState !== 'visible' || Date.now() - leavingAt < 15_000) {
        id = setTimeout(tick, ms)
        return
      }
      inflight = Date.now()
      mine.current = true
      start(() => router.refresh())
    }
    id = setTimeout(tick, ms)
    return () => clearTimeout(id)
    // `pending` back to false re-arms the timer: the next refresh is counted from the end of this one.
  }, [on, ms, pending, router])
}
