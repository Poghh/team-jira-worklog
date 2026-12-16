import 'server-only'

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const BUF = { maxBuffer: 128 * 1024 * 1024, timeout: 60_000 }

/**
 * A text copy of an office file the user attached (Word, RTF, ODT, Excel,
 * PowerPoint), so the agents can read it: the agent's file reader takes text,
 * images and PDF only. macOS textutil for documents; the XML inside the zip
 * for spreadsheets and slides. Returns the text, or '' when nothing was read.
 */
export async function officeText(file: string): Promise<string> {
  const ext = path.extname(file).slice(1).toLowerCase()
  if (['docx', 'doc', 'rtf', 'odt'].includes(ext)) return (await run('textutil', ['-convert', 'txt', '-stdout', file], BUF)).stdout.trim()
  if (ext === 'xlsx') return xlsxText(file)
  if (ext === 'pptx') return pptxText(file)
  return ''
}

const unzipList = async (file: string) => (await run('unzip', ['-Z1', file], BUF)).stdout.split('\n').filter(Boolean)
const unzipRead = async (file: string, entry: string) => (await run('unzip', ['-p', file, entry], BUF).catch(() => ({ stdout: '' }))).stdout

const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')

/** The text runs of an XML fragment (<t>…</t> / <a:t>…</a:t>), joined. */
const runs = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => decode(m[1])).join('')

const byNumber = (a: string, b: string) => Number(/(\d+)\.xml$/.exec(a)?.[1] ?? 0) - Number(/(\d+)\.xml$/.exec(b)?.[1] ?? 0)

/** Column letters → 0-based index (A → 0, AA → 26). */
const colIndex = (ref: string) => [...(/^[A-Z]+/.exec(ref)?.[0] ?? 'A')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1

async function xlsxText(file: string): Promise<string> {
  const entries = await unzipList(file)
  const shared = [...(await unzipRead(file, 'xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runs(m[1], 't'))
  // Sheet names in workbook order → their files (rels map rId → target).
  const wb = await unzipRead(file, 'xl/workbook.xml')
  const rels = await unzipRead(file, 'xl/_rels/workbook.xml.rels')
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g)].map((m) => [m[1], m[2].replace(/^\/?(xl\/)?/, 'xl/')]))
  let sheets = [...wb.matchAll(/<sheet\b[^>]*\bname="([^"]*)"[^>]*\br:id="([^"]+)"/g)].map((m) => ({ name: decode(m[1]), entry: target.get(m[2]) ?? '' })).filter((s) => entries.includes(s.entry))
  if (!sheets.length) sheets = entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e)).sort(byNumber).map((e, i) => ({ name: `Sheet${i + 1}`, entry: e }))
  const out: string[] = []
  for (const s of sheets) {
    const xml = await unzipRead(file, s.entry)
    const rows: string[] = []
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = []
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1]
        const body = c[2] ?? ''
        const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1]
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1]
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1]
        const text = type === 's' ? (shared[Number(v)] ?? '') : type === 'inlineStr' ? runs(body, 't') : decode(v ?? '')
        const at = ref ? colIndex(ref) : cells.length
        while (cells.length < at) cells.push('')
        cells[at] = text.replace(/\s*\n\s*/g, ' ')
      }
      if (cells.some((x) => x.trim())) rows.push(cells.join('\t'))
    }
    out.push(`## Sheet: ${s.name}\n${rows.join('\n')}`)
  }
  return out.join('\n\n').trim()
}

async function pptxText(file: string): Promise<string> {
  const slides = (await unzipList(file)).filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e)).sort(byNumber)
  const out: string[] = []
  for (const [i, e] of slides.entries()) {
    const xml = await unzipRead(file, e)
    const paras = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)].map((m) => runs(m[1], 'a:t').trim()).filter(Boolean)
    const notesEntry = e.replace('slides/slide', 'notesSlides/notesSlide')
    const notes = [...(await unzipRead(file, notesEntry)).matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)].map((m) => runs(m[1], 'a:t').trim()).filter((x) => x && !/^\d+$/.test(x))
    out.push(`## Slide ${i + 1}\n${paras.join('\n')}${notes.length ? `\n\nGhi chú: ${notes.join(' ')}` : ''}`)
  }
  return out.join('\n\n').trim()
}

/** Writes `<file>.txt` beside an office file; returns its name, or '' when it was not an office file / held no text. */
export async function writeOfficeText(file: string): Promise<string> {
  const text = await officeText(file).catch((err) => {
    console.error('[coding] office text', file, err)
    return ''
  })
  if (!text) return ''
  const out = `${file}.txt`
  await fs.writeFile(out, `<!-- Bản text của ${path.basename(file)} (app tự tạo để agent đọc) -->\n\n${text}\n`)
  return path.basename(out)
}
