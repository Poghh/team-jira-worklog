/*
 * A question the agent asks about a review point, taken apart so the user picks an answer instead of reading a block
 * of text: what is asked, the background, the choices it lists (A. / B. / C.) and the one it leans to.
 */

export interface AskParts {
  /** The question itself (its first paragraph). */
  title: string
  /** Why it is asked, what is known. */
  context: string
  /** Two or more lettered choices, else empty (the text is shown whole). */
  options: Array<{ key: string; text: string }>
  /** The letter the agent leans to, when it is one of the choices. */
  pick: string
  /** What it says after the choices (its reason). */
  advice: string
}

export function askParts(text: string): AskParts {
  const lines = text.replace(/\r/g, '').trim().split('\n')
  const isOpt = (l: string) => /^\s*(?:[-*]\s+)?(?:\*\*)?([A-H])[.):](?:\*\*)?\s+(\S.*)$/.exec(l)
  const first = lines.findIndex((l) => isOpt(l))
  const options: AskParts['options'] = []
  let end = first
  if (first >= 0)
    for (let i = first; i < lines.length; i++) {
      const m = isOpt(lines[i])
      // Letters in order only: a sentence that happens to start with «C. » is not a choice.
      if (m && m[1] === String.fromCharCode(65 + options.length)) options.push({ key: m[1], text: m[2].trim() })
      else if (!lines[i].trim()) {
        const next = lines.slice(i).find((l) => l.trim())
        if (!next || !isOpt(next)) break
      } else if (options.length && !m) options[options.length - 1].text += ` ${lines[i].trim()}`
      else break
      end = i + 1
    }
  const ok = options.length >= 2
  const before = (ok ? lines.slice(0, first) : lines).join('\n').replace(/\n*(?:Các\s+)?(?:lựa chọn|phương án)\s*:\s*$/i, '').trim()
  const paras = before.split(/\n\s*\n/)
  // «Tôi nghiêng về A: …» written right under the last choice is not part of that choice.
  const last = options[options.length - 1]
  const own = ok ? /(?:^|\s)((?:\*\*)?(?:Tôi|Mình)\s+(?:nghiêng về|đề xuất|khuyên)\s[\s\S]*)$/iu.exec(last.text) : null
  if (own?.index) last.text = last.text.slice(0, own.index).trim()
  const advice = ok ? [own?.index ? own[1] : '', lines.slice(end).join('\n').trim()].filter(Boolean).join('\n') : ''
  const lean = /(?:nghiêng về|đề xuất|khuyên|nên chọn)\s+(?:chọn\s+)?(?:cách\s+|phương án\s+)?\**([A-H])(?![\p{L}\p{N}])/iu.exec(advice)?.[1] ?? ''
  return { title: paras[0] ?? '', context: paras.slice(1).join('\n\n').trim(), options: ok ? options : [], pick: options.some((o) => o.key === lean) && ok ? lean : '', advice }
}
