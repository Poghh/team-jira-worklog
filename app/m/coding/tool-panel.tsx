'use client'

import { PANEL_COLORS, panelDocument, panelMessage } from '@/lib/modules/coding/tool-panel'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { toolPanelAction } from './actions'

const EVERY = 2_500

/**
 * A test tool's own control panel. The frame has no origin of its own (`sandbox` without allow-same-origin): it cannot
 * read the page, its cookies or the network; it only sends named commands and gets the tool's state.
 */
export function ToolPanel({ featureId, slug, title, html }: { featureId: number; slug: string; title: string; html: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const drawn = useRef('')
  const pressing = useRef(0)
  const [height, setHeight] = useState(120)
  const [err, setErr] = useState('')
  const doc = useMemo(() => {
    const css = getComputedStyle(document.documentElement)
    return panelDocument(html, Object.fromEntries(PANEL_COLORS.map((c) => [c, css.getPropertyValue(`--${c}`).trim()])))
  }, [html])

  const show = useCallback((state: unknown) => {
    const text = JSON.stringify(state ?? null)
    if (state === undefined || text === drawn.current) return
    drawn.current = text
    frame.current?.contentWindow?.postMessage({ tool: 'state', state }, '*')
  }, [])
  const read = useCallback(async () => {
    const r = await toolPanelAction(featureId, slug).catch(() => null)
    // A press on its way answers with a newer state.
    if (r?.ok && !pressing.current) show(r.state)
  }, [featureId, slug, show])

  useEffect(() => {
    const id = setInterval(() => document.visibilityState === 'visible' && void read(), EVERY)
    return () => clearInterval(id)
  }, [read])
  useEffect(() => {
    const heard = async (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return
      const m = panelMessage(e.data)
      if (m?.tool === 'height') return setHeight(m.height)
      if (m?.tool === 'ready') {
        drawn.current = ''
        return void read()
      }
      if (m?.tool !== 'send' || pressing.current >= 3) return
      pressing.current++
      const r = await toolPanelAction(featureId, slug, { name: m.name, data: m.data }).catch(() => ({ ok: false, message: 'Không gửi được, thử bấm lại.', state: undefined }))
      pressing.current--
      setErr(r.ok ? '' : r.message)
      show(r.state)
    }
    window.addEventListener('message', heard)
    return () => window.removeEventListener('message', heard)
  }, [featureId, slug, read, show])

  return (
    <div className="flex flex-col gap-1">
      <iframe ref={frame} title={`Bảng điều khiển ${title}`} sandbox="allow-scripts" srcDoc={doc} className="w-full border-0" style={{ height }} />
      {err && (
        <span role="alert" className="text-[12.5px] text-crit">
          {err}
        </span>
      )}
    </div>
  )
}
