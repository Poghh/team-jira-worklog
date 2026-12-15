/*
 * A screen's chosen mockup images put into its functional description by the app
 * itself — no agent turn, no rewrite of the document, no review again. Where:
 * the screen's images already there (replaced), else the `<!-- hình: … -->` note
 * for that screen. Nowhere to put them: the caller falls back to asking the agent.
 * Pure — tested without files.
 */

const key = (n: string) =>
  n
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** Same screen, allowing a longer / shorter name ("Menu thư mục (nhấn giữ tab)" ~ "Menu thư mục"). */
export function sameScreen(a: string, b: string): boolean {
  const x = key(a)
  const y = key(b)
  return Boolean(x && y) && (x === y || x.startsWith(y) || y.startsWith(x))
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export interface PlaceImage {
  file: string
  alt: string
}

/**
 * The document (front matter kept as it is) with the screen's images in place.
 * `placed` false when no spot was found — the text is then unchanged.
 */
export function placeMockupImages(doc: string, screen: string, slug: string, images: PlaceImage[]): { text: string; placed: boolean; how: 'replaced' | 'kept' | 'note' | ''; rest?: PlaceImage[] } {
  if (!images.length) return { text: doc, placed: false, how: '' }
  const lines = doc.replace(/\r/g, '').split('\n')
  const block = images.flatMap((im, i) => [...(i ? [''] : []), `![${im.alt.replace(/[[\]]/g, '')}](mockups/${im.file})`])
  // 1. The screen's images already in the document: its final shots (kept, see below), or only its wireframe / sketch —
  //    then the new set takes the first one's place.
  const own = new RegExp(`^!\\[[^\\]]*\\]\\(mockups/(?:sketch/)?${esc(slug)}(?:[._]|--)[^)]*\\)\\s*$`)
  const at = lines.map((l, i) => (own.test(l) ? i : -1)).filter((i) => i >= 0)
  // The screen's final shots already spread over the document (one per rule / state): a later collect may bring only
  // some of them (a re-shot or a new state). Those already there stay where they are; drafts of the screen
  // (sketches, option shots) go; new ones are handed back — where a new state belongs is the description's call.
  const draft = (l: string) => /\(mockups\/sketch\//.test(l) || new RegExp(`\\(mockups/${esc(slug)}--`).test(l)
  const finals = at.filter((i) => !draft(lines[i]))
  if (finals.length) {
    const has = (f: string) => finals.some((i) => lines[i].includes(`(mockups/${f})`))
    const rest = images.filter((im) => !has(im.file))
    const drop = new Set(at.filter((i) => draft(lines[i])))
    for (const i of [...drop]) if (!lines[i - 1]?.trim() && !lines[i + 1]?.trim()) drop.add(i - 1)
    const changed = drop.size > 0
    return { text: changed ? lines.filter((_, i) => !drop.has(i)).join('\n') : doc, placed: changed, how: 'kept', rest }
  }
  if (at.length) {
    const drop = new Set(at.slice(1))
    // The blank line before a removed image goes with it (no double gaps left).
    for (const i of at.slice(1)) if (!lines[i - 1]?.trim() && !lines[i + 1]?.trim()) drop.add(i - 1)
    const out: string[] = []
    lines.forEach((l, i) => {
      if (i === at[0]) out.push(...block)
      else if (!drop.has(i)) out.push(l)
    })
    return { text: out.join('\n'), placed: true, how: 'replaced' }
  }
  // 2. The note left where the screen's picture goes: <!-- hình: <screen> — … -->
  const note = lines.findIndex((l) => {
    const m = /^\s*<!--\s*hình:\s*(.+?)\s*-->\s*$/i.exec(l)
    return m ? sameScreen(m[1].split(/\s+[—–-]\s+/)[0], screen) : false
  })
  if (note >= 0) {
    const out = [...lines.slice(0, note), ...block, ...lines.slice(note + 1)]
    return { text: out.join('\n'), placed: true, how: 'note' }
  }
  return { text: doc, placed: false, how: '' }
}
