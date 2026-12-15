import 'server-only'

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { getRepo } from '../code-review/config'
import { featureRepos } from './model'
import { taskScope } from './scope'
import { isRustSdk } from './sdk-local'
import { getFeature, getTaskRow, listTasks } from './store'

const run = promisify(execFile)

/**
 * Static check of what an SDK task's FFI change breaks in the Swift apps that
 * consume it, without building iOS: the uniffi surface of
 * `bindings/matrix-sdk-ffi/src` is parsed before and after the task, the
 * differences are mapped to their generated Swift names, and the Swift of each
 * consumer repo (its feature base branch, and each unmerged code task worktree
 * of it) is searched for the call sites that stop compiling or need a look.
 */

export interface ApiChange {
  /** Rust type or `Type.method` / free fn name. */
  name: string
  kind: 'enum-added' | 'enum-removed' | 'record-changed' | 'fn-changed' | 'fn-removed'
  /** Short Vietnamese description, e.g. «CxChatFolderFlag thêm case .unread, .unmuted, .mentions, .unknown». */
  detail: string
}
export interface CompatIssue {
  file: string
  line: number
  level: 'break' | 'check'
  message: string
}
export interface CompatPlace {
  /** 'base' = the consumer repo's feature base branch on origin; 'task' = an unmerged code task worktree of that repo. */
  kind: 'base' | 'task'
  label: string
  taskId: number | null
  issues: CompatIssue[]
}
export interface CompatRepo {
  repoId: string
  repoName: string
  /** false: no Swift file of this repo mentions any changed type/function → unaffected. */
  uses: boolean
  places: CompatPlace[]
}
export interface SdkCompat {
  changes: ApiChange[]
  repos: CompatRepo[]
}

const FFI_DIR = 'matrix-rust-sdk/bindings/matrix-sdk-ffi/src'
const CACHE_MS = 60_000
const EXCLUDE = /(^|\/)Generated\/|Mocks\/Generated|SDKMocks\/|(^|\/)\.build\//

async function git(dir: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', dir, ...args], { maxBuffer: 256 * 1024 * 1024 })
  return stdout
}
const tryGit = (dir: string, args: string[]) => git(dir, args).catch(() => '')

/* ── source cleaning ────────────────────────────────────────────────────── */

/** Comments and string-literal contents replaced by spaces (newlines kept, so offsets and lines stay). */
function blankCode(src: string, lang: 'rust' | 'swift'): string {
  const c = src.split('')
  const n = src.length
  const blank = (a: number, b: number) => {
    for (let k = a; k < Math.min(b, n); k++) if (c[k] !== '\n') c[k] = ' '
  }
  let i = 0
  while (i < n) {
    const ch = src[i]
    const nx = src[i + 1]
    if (ch === '/' && nx === '/') {
      let j = src.indexOf('\n', i)
      if (j < 0) j = n
      blank(i, j)
      i = j
      continue
    }
    if (ch === '/' && nx === '*') {
      let depth = 1
      let j = i + 2
      while (j < n && depth) {
        if (src[j] === '/' && src[j + 1] === '*') (depth++, (j += 2))
        else if (src[j] === '*' && src[j + 1] === '/') (depth--, (j += 2))
        else j++
      }
      blank(i, j)
      i = j
      continue
    }
    if (lang === 'swift' && src.startsWith('"""', i)) {
      const e = src.indexOf('"""', i + 3)
      const j = e < 0 ? n : e
      blank(i + 3, j)
      i = j + 3
      continue
    }
    if (lang === 'rust' && (ch === 'r' || (ch === 'b' && nx === 'r')) && !/\w/.test(src[i - 1] ?? '')) {
      const m = /^b?r(#*)"/.exec(src.slice(i, i + 40))
      if (m) {
        const close = '"' + m[1]
        const start = i + m[0].length
        const e = src.indexOf(close, start)
        const j = e < 0 ? n : e
        blank(start, j)
        i = j + close.length
        continue
      }
    }
    if (ch === '"') {
      let j = i + 1
      while (j < n && src[j] !== '"') {
        if (src[j] === '\\' && lang === 'swift' && src[j + 1] === '(') {
          // String interpolation: skip to its closing paren.
          let d = 0
          j++
          for (; j < n; j++) {
            if (src[j] === '(') d++
            else if (src[j] === ')' && !--d) break
          }
          j++
          continue
        }
        if (src[j] === '\\') j++
        j++
      }
      blank(i + 1, j)
      i = j + 1
      continue
    }
    if (lang === 'rust' && ch === "'") {
      if (nx === '\\') {
        const j = src.indexOf("'", i + 2)
        if (j > 0 && j - i < 12) {
          blank(i + 1, j)
          i = j + 1
          continue
        }
      } else if (src[i + 2] === "'") {
        blank(i + 1, i + 2)
        i += 3
        continue
      }
    }
    i++
  }
  return c.join('')
}

const PAIRS: Record<string, string> = { '{': '}', '(': ')', '[': ']' }

/** Index of the bracket closing the one at `open` (code already blanked). */
function closeOf(s: string, open: number): number {
  const o = s[open]
  const cl = PAIRS[o]
  let d = 0
  for (let i = open; i < s.length; i++) {
    if (s[i] === o) d++
    else if (s[i] === cl && !--d) return i
  }
  return s.length
}

/** Split on commas outside any (), [], {}, <> (`->` is not a bracket). */
function splitTop(body: string, sep = ','): string[] {
  const out: string[] = []
  let d = 0
  let last = 0
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') d++
    else if (ch === ')' || ch === ']' || ch === '}' || (ch === '>' && body[i - 1] !== '-')) d--
    else if (ch === sep && d === 0) {
      out.push(body.slice(last, i))
      last = i + 1
    }
  }
  out.push(body.slice(last))
  return out.filter((x) => x.trim())
}

/** Text of the attributes / keywords just before an item (back to the previous `{`, `}` or `;`). */
function attrsBefore(s: string, idx: number): string {
  let k = idx - 1
  while (k >= 0 && s[k] !== '{' && s[k] !== '}' && s[k] !== ';') k--
  return s.slice(k + 1, idx)
}

const stripAttrs = (x: string) => x.replace(/#\s*!?\s*\[[^\]]*\]/g, ' ')

/** Brace depth at each offset ({} only). */
function depthAt(s: string): Int32Array {
  const d = new Int32Array(s.length + 1)
  let cur = 0
  for (let i = 0; i < s.length; i++) {
    d[i] = cur
    if (s[i] === '{') cur++
    else if (s[i] === '}') cur--
  }
  d[s.length] = cur
  return d
}

function lineOf(s: string, idx: number): number {
  let n = 1
  for (let i = 0; i < idx && i < s.length; i++) if (s.charCodeAt(i) === 10) n++
  return n
}

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/* ── Rust uniffi surface ────────────────────────────────────────────────── */

interface RustEnum {
  name: string
  isError: boolean
  variants: string[]
}
interface RustRecord {
  name: string
  /** `name: Type`, in declaration order. */
  fields: string[]
}
interface RustFn {
  key: string
  owner: string
  name: string
  sig: string
  ctor: boolean
  callback: boolean
}
interface RustApi {
  enums: Map<string, RustEnum>
  records: Map<string, RustRecord>
  fns: Map<string, RustFn>
}

const collapse = (x: string) =>
  x
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/,?\s*\)/g, ')')
    .replace(/<\s+/g, '<')
    .replace(/,?\s*>/g, '>')
    .replace(/\s*->\s*/g, ' -> ')
    .trim()
const sigKey = (x: string) => collapse(x).replace(/\s*([(),:<>&[\]]|->)\s*/g, '$1')

/** `fn name(params) -> ret` from the `fn` at `at`, up to its body or `;`. */
function readSig(s: string, at: number): string {
  const open = s.indexOf('(', at)
  if (open < 0) return ''
  const close = closeOf(s, open)
  let j = close + 1
  while (j < s.length && s[j] !== '{' && s[j] !== ';') j++
  return collapse(s.slice(at, j).replace(/\bwhere\b[\s\S]*$/, ''))
}

function fnsIn(s: string, from: number, to: number, owner: string, callback: boolean, api: RustApi, d: Int32Array) {
  const base = d[from]
  const re = /\bfn\s+(\w+)/g
  re.lastIndex = from
  for (let m = re.exec(s); m && m.index < to; m = re.exec(s)) {
    if (d[m.index] !== base) continue
    const attrs = attrsBefore(s, m.index)
    if (/\bpub\s*\(\s*crate\s*\)/.test(attrs)) continue
    const name = m[1]
    const key = owner ? `${owner}.${name}` : name
    api.fns.set(key, { key, owner, name, sig: readSig(s, m.index), ctor: /\bconstructor\b/.test(attrs), callback })
  }
}

function parseRust(src: string): RustApi {
  const api: RustApi = { enums: new Map(), records: new Map(), fns: new Map() }
  if (!src) return api
  let s = blankCode(src, 'rust')
  // Unit tests are not part of the surface.
  for (const m of [...s.matchAll(/#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/g)]) {
    const open = m.index + m[0].length - 1
    const end = closeOf(s, open)
    s = s.slice(0, m.index) + s.slice(m.index, end + 1).replace(/[^\n]/g, ' ') + s.slice(end + 1)
  }
  const d = depthAt(s)

  for (const m of s.matchAll(/\bpub\s+enum\s+(\w+)[^{;]*\{/g)) {
    const attrs = attrsBefore(s, m.index)
    const isError = /\buniffi::Error\b/.test(attrs)
    if (!isError && !/\buniffi::Enum\b/.test(attrs)) continue
    const open = m.index + m[0].length - 1
    const body = s.slice(open + 1, closeOf(s, open))
    const variants = splitTop(body)
      .map((v) => /^\s*([A-Z]\w*)/.exec(stripAttrs(v))?.[1])
      .filter((v): v is string => !!v)
    api.enums.set(m[1], { name: m[1], isError, variants })
  }

  for (const m of s.matchAll(/\bpub\s+struct\s+(\w+)[^{;]*\{/g)) {
    if (!/\buniffi::Record\b/.test(attrsBefore(s, m.index))) continue
    const open = m.index + m[0].length - 1
    const body = s.slice(open + 1, closeOf(s, open))
    const fields = splitTop(body)
      .map((f) => /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?(\w+)\s*:\s*([\s\S]+)$/.exec(stripAttrs(f)))
      .filter((f): f is RegExpExecArray => !!f)
      .map((f) => `${f[1]}: ${sigKey(f[2])}`)
    api.records.set(m[1], { name: m[1], fields })
  }

  for (const m of s.matchAll(/\bimpl\s+(\w+)\s*\{/g)) {
    if (!/\bexport\b/.test(attrsBefore(s, m.index))) continue
    const open = m.index + m[0].length - 1
    fnsIn(s, open + 1, closeOf(s, open), m[1], false, api, d)
  }

  for (const m of s.matchAll(/\bpub\s+trait\s+(\w+)[^{;]*\{/g)) {
    const attrs = attrsBefore(s, m.index)
    if (!/\bexport\b|\bcallback_interface\b/.test(attrs)) continue
    const open = m.index + m[0].length - 1
    fnsIn(s, open + 1, closeOf(s, open), m[1], /callback_interface|with_foreign/.test(attrs), api, d)
  }

  for (const m of s.matchAll(/\bpub\s+(?:async\s+)?fn\s+(\w+)/g)) {
    if (d[m.index] !== 0 || !/\bexport\b/.test(attrsBefore(s, m.index))) continue
    api.fns.set(m[1], { key: m[1], owner: '', name: m[1], sig: readSig(s, m.index + m[0].indexOf('fn')), ctor: false, callback: false })
  }
  return api
}

function mergeApi(list: RustApi[]): RustApi {
  const out: RustApi = { enums: new Map(), records: new Map(), fns: new Map() }
  for (const a of list) {
    a.enums.forEach((v, k) => out.enums.set(k, v))
    a.records.forEach((v, k) => out.records.set(k, v))
    a.fns.forEach((v, k) => out.fns.set(k, v))
  }
  return out
}

/* ── Swift names ────────────────────────────────────────────────────────── */

/** Words as heck splits them: `_`, lower→Upper, acronym→Word; digits stay in their word (`get_3pids` → get, 3pids). */
const words = (id: string) => id.split('_').flatMap((p) => p.match(/[A-Z]+(?![a-z])\d*|[A-Z]?[a-z\d]+|\d+/g) ?? [])
const cap = (w: string) => w[0].toUpperCase() + w.slice(1).toLowerCase()

/** uniffi (heck) lowerCamelCase: `get_all_folders` → `getAllFolders`, `URLPreview` → `urlPreview`. */
function lowerCamel(id: string): string {
  return words(id).map((w, i) => (i === 0 ? w.toLowerCase() : cap(w))).join('')
}

/** uniffi (heck) UpperCamelCase, used for Error enum cases: `OTPIsInvalid` → `OtpIsInvalid`. */
const upperCamel = (id: string) => words(id).map(cap).join('')

/* ── changes ────────────────────────────────────────────────────────────── */

interface Change {
  api: ApiChange
  /** Swift type the change is about (enum / record / method owner). */
  type: string
  /** Swift case names added / removed (enums). */
  cases: string[]
  /** All Swift case names of the enum, old and new. */
  allCases: string[]
  whole: boolean
  /** Swift function name ('' for constructors and types). */
  swift: string
  fn: RustFn | null
  oldSig: string
  newSig: string
}

const list = (xs: string[], dot = true) => xs.map((x) => (dot ? '.' + x : x)).join(', ')
const short = (x: string, n = 120) => (x.length > n ? x.slice(0, n - 1) + '…' : x)

function diffApi(o: RustApi, n: RustApi): Change[] {
  const out: Change[] = []
  const base = { cases: [] as string[], allCases: [] as string[], whole: false, swift: '', fn: null, oldSig: '', newSig: '' }

  for (const [name, oe] of o.enums) {
    const ne = n.enums.get(name)
    const sw = (v: string) => ((ne ?? oe).isError ? upperCamel(v) : lowerCamel(v))
    const allCases = [...new Set([...oe.variants, ...(ne?.variants ?? [])].map(sw))]
    if (!ne) {
      out.push({ ...base, type: name, allCases, whole: true, cases: oe.variants.map(sw), api: { name, kind: 'enum-removed', detail: `${name} bị xoá khỏi SDK` } })
      continue
    }
    const added = ne.variants.filter((v) => !oe.variants.includes(v)).map(sw)
    const removed = oe.variants.filter((v) => !ne.variants.includes(v)).map(sw)
    if (added.length) out.push({ ...base, type: name, allCases, cases: added, api: { name, kind: 'enum-added', detail: `${name} thêm case ${list(added)}` } })
    if (removed.length) out.push({ ...base, type: name, allCases, cases: removed, api: { name, kind: 'enum-removed', detail: `${name} bỏ case ${list(removed)}` } })
  }

  for (const [name, or] of o.records) {
    const nr = n.records.get(name)
    if (!nr) {
      out.push({ ...base, type: name, whole: true, api: { name, kind: 'record-changed', detail: `${name} bị xoá khỏi SDK` } })
      continue
    }
    if (or.fields.join('|') === nr.fields.join('|')) continue
    const fname = (f: string) => f.slice(0, f.indexOf(':'))
    const oMap = new Map(or.fields.map((f) => [fname(f), f]))
    const nMap = new Map(nr.fields.map((f) => [fname(f), f]))
    const added = [...nMap.keys()].filter((k) => !oMap.has(k)).map(lowerCamel)
    const removed = [...oMap.keys()].filter((k) => !nMap.has(k)).map(lowerCamel)
    const typed = [...nMap.keys()].filter((k) => oMap.has(k) && oMap.get(k) !== nMap.get(k)).map(lowerCamel)
    const parts = [
      added.length && `thêm field ${list(added, false)}`,
      removed.length && `bỏ field ${list(removed, false)}`,
      typed.length && `đổi kiểu ${list(typed, false)}`,
    ].filter(Boolean) as string[]
    if (!parts.length) parts.push('đổi thứ tự field')
    out.push({ ...base, type: name, api: { name, kind: 'record-changed', detail: `${name}: ${parts.join('; ')}` } })
  }

  for (const [key, of] of o.fns) {
    const nf = n.fns.get(key)
    const swift = of.ctor && of.name === 'new' ? '' : lowerCamel(of.name)
    const shown = of.owner ? `${of.owner}.${swift || 'init'}` : swift
    if (!nf) {
      out.push({ ...base, type: of.owner, swift, fn: of, oldSig: of.sig, api: { name: key, kind: 'fn-removed', detail: `${shown} bị xoá khỏi SDK` } })
    } else if (sigKey(of.sig) !== sigKey(nf.sig)) {
      out.push({
        ...base,
        type: of.owner,
        swift,
        fn: nf,
        oldSig: of.sig,
        newSig: nf.sig,
        api: { name: key, kind: 'fn-changed', detail: `${shown}: chữ ký đổi ${short(of.sig, 90)} → ${short(nf.sig, 90)}` },
      })
    }
  }
  return out
}

/* ── Swift scan ─────────────────────────────────────────────────────────── */

interface SwitchInfo {
  at: number
  subject: string
  labels: Array<{ name: string; at: number }>
  hasDefault: boolean
}

function switchesOf(s: string): SwitchInfo[] {
  const out: SwitchInfo[] = []
  for (const m of s.matchAll(/\bswitch\s+([^{};\n]+?)\s*\{/g)) {
    const open = m.index + m[0].length - 1
    const close = closeOf(s, open)
    // The switch body with nested blocks blanked: only its own case labels stay.
    const raw = s.slice(open + 1, close)
    let flat = ''
    let d = 0
    for (const ch of raw) {
      if (ch === '{') d++
      flat += d > 0 && ch !== '\n' ? ' ' : ch
      if (ch === '}') d--
    }
    const labels: SwitchInfo['labels'] = []
    let hasDefault = /(?:^|\n)[ \t]*(?:@unknown\s+)?default\s*:/.test(flat)
    for (const c of flat.matchAll(/(?:^|[\n;])[ \t]*case\b/g)) {
      let j = c.index + c[0].length
      let pd = 0
      const start = j
      for (; j < flat.length; j++) {
        const ch = flat[j]
        if (ch === '(' || ch === '[') pd++
        else if (ch === ')' || ch === ']') pd--
        else if (ch === ':' && pd === 0) break
      }
      const pattern = flat.slice(start, j).replace(/\bwhere\b[\s\S]*$/, '')
      for (const p of splitTop(pattern)) {
        if (/^\s*(?:_|(?:let|var)\s+\w+)\s*$/.test(p)) hasDefault = true
        for (const x of p.matchAll(/\.(\w+)/g)) labels.push({ name: x[1], at: open + 1 + start + (x.index ?? 0) })
      }
    }
    out.push({ at: m.index, subject: m[1].trim(), labels, hasDefault })
  }
  return out
}

/** The switch is over a value declared in this file as `type` (or `[type]`, `type?`). */
function typedSwitch(s: string, sw: SwitchInfo, type: string): boolean {
  if (sw.subject === 'self') return false
  const id = /([A-Za-z_]\w*)\s*[?!]?\s*$/.exec(sw.subject)?.[1]
  if (!id || id === 'self') return false
  return new RegExp(`\\b${esc(id)}\\s*:\\s*\\[?\\s*(?:\\w+\\.)?${esc(type)}\\s*[?!]?\\s*\\]?(?!\\w)`).test(s)
}

function scanSwift(file: string, s: string, changes: Change[], appFuncs: Set<string>): CompatIssue[] {
  const out: CompatIssue[] = []
  const add = (at: number, level: CompatIssue['level'], message: string) => out.push({ file, line: lineOf(s, at), level, message })
  const mentions = (t: string) => !!t && new RegExp(`\\b${esc(t)}\\b`).test(s)
  let switches: SwitchInfo[] | null = null
  const sws = () => (switches ??= switchesOf(s))

  for (const c of changes) {
    const k = c.api.kind
    if ((k === 'enum-added' || k === 'enum-removed' || k === 'record-changed') && !mentions(c.type)) continue

    if (c.whole) {
      for (const m of s.matchAll(new RegExp(`\\b${esc(c.type)}\\b`, 'g'))) add(m.index, 'break', `${c.type} không còn trong SDK`)
      continue
    }
    if (k === 'enum-added') {
      for (const sw of sws()) {
        if (sw.hasDefault || !typedSwitch(s, sw, c.type)) continue
        const names = new Set(sw.labels.map((l) => l.name))
        if (!c.allCases.some((x) => names.has(x))) continue
        const missing = c.cases.filter((x) => !names.has(x))
        if (missing.length) add(sw.at, 'break', `switch trên ${c.type} thiếu ${list(missing)} (không có default)`)
      }
    } else if (k === 'enum-removed') {
      const done = new Set<number>()
      for (const sw of sws()) {
        if (!typedSwitch(s, sw, c.type)) continue
        for (const l of sw.labels) if (c.cases.includes(l.name)) (done.add(lineOf(s, l.at)), add(l.at, 'break', `case .${l.name} của ${c.type} không còn trong SDK`))
      }
      for (const m of s.matchAll(new RegExp(`\\b${esc(c.type)}\\s*\\.\\s*(${c.cases.map(esc).join('|')})\\b`, 'g'))) {
        if (!done.has(lineOf(s, m.index))) (done.add(lineOf(s, m.index)), add(m.index, 'break', `${c.type}.${m[1]} không còn trong SDK`))
      }
      // Bare `.case` on a line that names the type: likely the same enum, worth a look.
      for (const m of s.matchAll(new RegExp(`\\.(${c.cases.map(esc).join('|')})\\b`, 'g'))) {
        const ln = lineOf(s, m.index)
        if (done.has(ln)) continue
        const lineText = s.split('\n')[ln - 1] ?? ''
        if (new RegExp(`\\b${esc(c.type)}\\b`).test(lineText)) (done.add(ln), add(m.index, 'check', `.${m[1]} có thể là case đã bỏ của ${c.type}`))
      }
    } else if (k === 'record-changed') {
      for (const m of s.matchAll(new RegExp(`\\b${esc(c.type)}\\s*\\(`, 'g'))) add(m.index, 'check', `khởi tạo ${c.type}(…) — ${c.api.detail.slice(c.type.length + 2)}`)
    } else {
      const f = c.fn!
      const shown = f.owner ? `${f.owner}.${c.swift || 'init'}` : c.swift
      const why = k === 'fn-removed' ? 'không còn trong SDK' : `chữ ký đổi: ${short(c.oldSig, 70)} → ${short(c.newSig, 70)}`
      if (!c.swift) {
        if (!mentions(f.owner)) continue
        for (const m of s.matchAll(new RegExp(`\\b${esc(f.owner)}\\s*\\(`, 'g'))) add(m.index, k === 'fn-removed' ? 'break' : 'check', `${shown} ${why}`)
        continue
      }
      if (f.callback) {
        for (const m of s.matchAll(new RegExp(`\\bfunc\\s+${esc(c.swift)}\\s*\\(`, 'g'))) add(m.index, 'check', `triển khai ${shown} (callback) — ${why}`)
        continue
      }
      const own = appFuncs.has(c.swift)
      const level: CompatIssue['level'] = k === 'fn-removed' && !own ? 'break' : 'check'
      const note = own ? ' (app cũng có hàm cùng tên — xem có phải gọi SDK không)' : ''
      for (const m of s.matchAll(new RegExp(`\\.${esc(c.swift)}\\s*\\(`, 'g'))) add(m.index, level, `${shown} ${why}${note}`)
    }
  }
  return out
}

/* ── places ─────────────────────────────────────────────────────────────── */

interface Place {
  kind: CompatPlace['kind']
  label: string
  taskId: number | null
  /** Cache-key part: the ref's sha / the worktree's HEAD. */
  sha: string
  /** Repo-relative Swift files that mention any of the words. */
  files(words: string[]): Promise<string[]>
  read(file: string): Promise<string>
}

const grepArgs = (words: string[]) => ['-l', '-w', '-F', ...words.flatMap((w) => ['-e', w])]

async function basePlace(dir: string, baseRef: string): Promise<Place | null> {
  for (const ref of [`origin/${baseRef}`, baseRef]) {
    const sha = (await tryGit(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])).trim()
    if (!sha) continue
    return {
      kind: 'base',
      label: `nhánh ${baseRef}`,
      taskId: null,
      sha,
      files: async (words) =>
        (await tryGit(dir, ['grep', ...grepArgs(words), sha, '--', '*.swift']))
          .split('\n')
          .map((l) => l.slice(sha.length + 1))
          .filter((f) => f && !EXCLUDE.test(f)),
      read: (file) => tryGit(dir, ['show', `${sha}:${file}`]),
    }
  }
  return null
}

async function taskPlace(wt: string, label: string, taskId: number): Promise<Place> {
  const sha = (await tryGit(wt, ['rev-parse', 'HEAD'])).trim()
  return {
    kind: 'task',
    label,
    taskId,
    sha,
    files: async (words) =>
      (await tryGit(wt, ['grep', '--untracked', ...grepArgs(words), '--', '*.swift'])).split('\n').filter((f) => f && !EXCLUDE.test(f)),
    read: (file) => fs.readFile(path.join(wt, file), 'utf8').catch(() => ''),
  }
}

async function scanPlace(place: Place, changes: Change[]): Promise<{ uses: boolean; issues: CompatIssue[] }> {
  const words = [...new Set(changes.flatMap((c) => [c.type, c.swift]).filter((w) => w && w.length > 2))]
  if (!words.length) return { uses: false, issues: [] }
  const files = await place.files(words)
  if (!files.length) return { uses: false, issues: [] }
  const sources = await Promise.all(files.map(async (f) => ({ file: f, s: blankCode(await place.read(f), 'swift') })))
  // Functions the app declares itself under an SDK name: calls may be to its own.
  const appFuncs = new Set<string>()
  for (const c of changes) {
    if (c.swift && sources.some((x) => new RegExp(`\\bfunc\\s+${esc(c.swift)}\\b`).test(x.s))) appFuncs.add(c.swift)
  }
  const seen = new Set<string>()
  const issues = sources
    .flatMap((x) => scanSwift(x.file, x.s, changes, appFuncs))
    .filter((i) => {
      const k = `${i.file}:${i.line}:${i.message}`
      return seen.has(k) ? false : (seen.add(k), true)
    })
    .sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1))
  return { uses: true, issues }
}

/* ── entry ──────────────────────────────────────────────────────────────── */

const cache = new Map<number, { key: string; at: number; value: SdkCompat }>()

/** null when the task is not an SDK task (no worktree / not isRustSdk). */
export async function sdkCompat(taskId: number): Promise<SdkCompat | null> {
  const task = getTaskRow(taskId)
  if (!task?.worktree || !existsSync(task.worktree) || !isRustSdk(task.worktree)) return null
  const feature = getFeature(task.featureId)
  if (!feature) return null
  const wt = task.worktree
  const { base } = taskScope(task, feature)

  const head = (await tryGit(wt, ['rev-parse', 'HEAD'])).trim()
  let mb = (await tryGit(wt, ['merge-base', 'HEAD', `origin/${base}`])).trim()
  if (!mb) mb = (await tryGit(wt, ['merge-base', 'HEAD', base])).trim()
  const [diffNames, untracked] = await Promise.all([
    mb ? tryGit(wt, ['diff', '--name-only', mb, '--', FFI_DIR]) : Promise.resolve(''),
    tryGit(wt, ['ls-files', '--others', '--exclude-standard', '--', FFI_DIR]),
  ])
  const changed = [...new Set([...diffNames.split('\n'), ...untracked.split('\n')].filter((f) => f.endsWith('.rs')))]
  const mtimes = await Promise.all(changed.map((f) => fs.stat(path.join(wt, f)).then((st) => st.mtimeMs, () => 0)))

  // Consumer repos and their places (cheap: rev-parse only).
  const allTasks = listTasks(feature.id)
  const consumers = await Promise.all(
    featureRepos(feature)
      .filter((r) => r.repoId !== task.repoId)
      .map(async (r) => {
        const repo = getRepo(r.repoId)
        const places: Place[] = []
        if (repo?.localPath && existsSync(repo.localPath)) {
          const bp = await basePlace(repo.localPath, r.baseRef)
          if (bp) places.push(bp)
        }
        const open = allTasks.filter(
          (t) => t.mode === 'code' && !t.uiMockup && t.repoId === r.repoId && t.state !== 'merged' && t.worktree && existsSync(t.worktree),
        )
        for (const t of open) places.push(await taskPlace(t.worktree, `task ${t.keys.join(', ') || '#' + t.id} (worktree)`, t.id))
        return { repoId: r.repoId, repoName: repo?.name ?? r.repoId, places }
      }),
  )

  const key = [head, mb, ...changed.map((f, i) => `${f}@${mtimes[i]}`), ...consumers.flatMap((c) => c.places.map((p) => `${c.repoId}:${p.label}:${p.sha}`))].join('|')
  const hit = cache.get(taskId)
  if (hit && hit.key === key && Date.now() - hit.at < CACHE_MS) return hit.value

  const [olds, news] = await Promise.all([
    Promise.all(changed.map((f) => (mb ? tryGit(wt, ['show', `${mb}:${f}`]) : Promise.resolve('')).then(parseRust))),
    Promise.all(changed.map((f) => fs.readFile(path.join(wt, f), 'utf8').catch(() => '').then(parseRust))),
  ])
  const changes = diffApi(mergeApi(olds), mergeApi(news))

  const repos: CompatRepo[] = await Promise.all(
    consumers.map(async (c) => {
      const scanned = await Promise.all(c.places.map((p) => (changes.length ? scanPlace(p, changes) : Promise.resolve({ uses: false, issues: [] }))))
      return {
        repoId: c.repoId,
        repoName: c.repoName,
        uses: scanned.some((x) => x.uses),
        places: c.places.map((p, i) => ({ kind: p.kind, label: p.label, taskId: p.taskId, issues: scanned[i].issues })),
      }
    }),
  )

  const value: SdkCompat = { changes: changes.map((c) => c.api), repos }
  cache.set(taskId, { key, at: Date.now(), value })
  return value
}
