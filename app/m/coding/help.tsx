'use client'

/**
 * A "?" beside a control that explains it on hover (or keyboard focus): what it
 * does, what it changes, when to use it. `align` = the edge the bubble sticks
 * to, so it opens away from the panel border ('right' for controls on the
 * right side, 'left' for those on the left); `side='top'` opens it upward
 * (controls pinned to the bottom of the screen).
 *
 * A named group (`group/help`): an outer `group` being hovered must not open
 * every bubble inside it.
 */
export function Help({ text, align = 'right', side = 'bottom' }: { text: string; align?: 'left' | 'right'; side?: 'top' | 'bottom' }) {
  return (
    <span className="group/help relative inline-flex shrink-0 align-middle">
      <span
        tabIndex={0}
        role="img"
        aria-label={text}
        className="inline-flex size-4 cursor-help items-center justify-center rounded-full border border-line-strong text-[10.5px] font-semibold text-ink-3 hover:border-accent hover:text-accent-ink focus:border-accent focus:outline-none"
      >
        ?
      </span>
      <span
        role="tooltip"
        className={
          'pointer-events-none invisible absolute z-50 w-72 rounded-md border border-line-strong bg-surface px-3 py-2 text-left text-[12px] leading-snug font-normal whitespace-normal normal-case text-ink opacity-0 shadow-xl transition-opacity group-hover/help:visible group-hover/help:opacity-100 group-focus-within/help:visible group-focus-within/help:opacity-100 ' +
          (align === 'right' ? 'right-0 ' : 'left-0 ') +
          (side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5')
        }
      >
        {text}
      </span>
    </span>
  )
}
