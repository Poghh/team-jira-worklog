'use client'

import { useEffect, useState } from 'react'

/**
 * An image that opens full screen when clicked. Every ZoomImg on the page is one
 * gallery: ← → move between them, Esc closes, a click on the big image shows it at
 * its real size (scroll to see it all).
 */
export function ZoomImg({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [at, setAt] = useState<number | null>(null)
  const [list, setList] = useState<Array<{ src: string; alt: string }>>([])
  const show = () => {
    const all = [...document.querySelectorAll<HTMLImageElement>('img[data-zoom]')].map((x) => ({ src: x.getAttribute('src') ?? '', alt: x.alt }))
    setList(all)
    setAt(
      Math.max(
        0,
        all.findIndex((x) => x.src === src),
      ),
    )
  }
  return (
    <>
      <button type="button" className={'block cursor-zoom-in ' + (className?.includes('w-full') ? 'w-full' : 'shrink-0')} onClick={show} aria-label={`Phóng to ${alt}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img data-zoom src={src} alt={alt} className={className} />
      </button>
      {at !== null && list[at] && <Viewer list={list} at={at} setAt={setAt} />}
    </>
  )
}

function Viewer({ list, at, setAt }: { list: Array<{ src: string; alt: string }>; at: number; setAt: (n: number | null) => void }) {
  const [real, setReal] = useState(false)
  const go = (d: number) => {
    setReal(false)
    setAt((at + d + list.length) % list.length)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAt(null)
      else if (e.key === 'ArrowRight' && list.length > 1) go(1)
      else if (e.key === 'ArrowLeft' && list.length > 1) go(-1)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', key, true)
      document.body.style.overflow = overflow
    }
  })
  const cur = list[at]
  const nav = 'absolute top-1/2 -translate-y-1/2 rounded-full bg-white/15 px-3 py-2 text-[22px] text-white hover:bg-white/30'
  return (
    <div role="dialog" aria-modal aria-label={cur.alt} className="fixed inset-0 z-[100] flex flex-col bg-black/95" onClick={() => setAt(null)}>
      <div className="flex items-center gap-3 px-4 py-2 text-[12.5px] text-white/85" onClick={(e) => e.stopPropagation()}>
        <span className="min-w-0 flex-1 truncate font-mono">{cur.alt}</span>
        {list.length > 1 && (
          <span>
            {at + 1} / {list.length}
          </span>
        )}
        <span className="text-white/60">{real ? 'Kích thước thật — bấm ảnh để thu lại' : 'Bấm ảnh để xem kích thước thật'}</span>
        <a href={cur.src} target="_blank" rel="noreferrer" className="underline">
          Mở tab mới
        </a>
        <button type="button" className="rounded px-2 text-[18px] hover:bg-white/20" onClick={() => setAt(null)} aria-label="Đóng">
          ✕
        </button>
      </div>
      <div className={'relative min-h-0 flex-1 ' + (real ? 'overflow-auto' : 'flex items-center justify-center p-3')}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={cur.src}
          alt={cur.alt}
          className={real ? 'mx-auto max-w-none cursor-zoom-out bg-white' : 'max-h-full max-w-full cursor-zoom-in rounded bg-white object-contain'}
          onClick={(e) => {
            e.stopPropagation()
            setReal(!real)
          }}
        />
      </div>
      {list.length > 1 && (
        <>
          <button type="button" className={nav + ' left-3'} onClick={(e) => (e.stopPropagation(), go(-1))} aria-label="Ảnh trước">
            ‹
          </button>
          <button type="button" className={nav + ' right-3'} onClick={(e) => (e.stopPropagation(), go(1))} aria-label="Ảnh sau">
            ›
          </button>
        </>
      )}
    </div>
  )
}
