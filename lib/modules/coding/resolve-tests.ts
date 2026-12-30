import 'server-only'

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { getCodingConfig } from './config'
import { changedFiles, mergeBase } from './git'

/**
 * The tests to run after two sides are merged. Git only tells about lines both sides touched; a test one side wrote
 * can still assert what the other side changed on purpose, in another file. That shows only when the tests run.
 */

export function testCommand(cfg: ReturnType<typeof getCodingConfig>, workdir: string, repoId: string): string {
  const own = cfg.repoTests[repoId]
  if (own?.command) return own.command
  const scheme = own?.scheme || cfg.scheme
  if (!scheme) return ''
  const extra = own?.testArgs || cfg.testArgs
  const derived = path.join(path.dirname(workdir), `.derived-${path.basename(workdir)}`)
  return `xcodebuild test -scheme '${scheme}' -destination '${own?.destination || cfg.destination}' -derivedDataPath '${derived}'${extra ? ` ${extra}` : ''}`
}

/** The crate a file belongs to: its folder, package name, workspace folder, and whether it has the `testing` feature CI turns on. */
function crateOf(dir: string, file: string): { dir: string; name: string; workspace: string; testing: boolean } | null {
  for (let d = path.dirname(file); d !== '.'; d = path.dirname(d)) {
    const toml = path.join(dir, d, 'Cargo.toml')
    if (!existsSync(toml)) continue
    const text = readFileSync(toml, 'utf8')
    const name = /^name\s*=\s*"([^"]+)"/m.exec(text.split(/^\[package\]/m)[1]?.split(/^\[/m)[0] ?? '')?.[1]
    if (!name) return null
    for (let w = d; ; w = path.dirname(w)) {
      const t = path.join(dir, w, 'Cargo.toml')
      if (existsSync(t) && /^\[workspace\]/m.test(readFileSync(t, 'utf8'))) return { dir: d, name, workspace: w, testing: /^testing\s*=/m.test(text) }
      if (w === '.') return null
    }
  }
  return null
}

/** `cargo test` on the crates BOTH sides changed, one command per workspace ([] = not a Rust repo, or no crate in common). */
export function sharedCrateTests(dir: string, work: string[], env: string[]): string[] {
  const crates = (files: string[]) => new Map(files.filter((f) => /\.rs$|Cargo\.toml$/.test(f)).map((f) => crateOf(dir, f)).filter((c) => c !== null).map((c) => [c.dir, c]))
  const theirs = crates(env)
  const by = new Map<string, Array<{ name: string; testing: boolean }>>()
  for (const [d, c] of crates(work)) if (theirs.has(d)) by.set(c.workspace, [...(by.get(c.workspace) ?? []), c])
  return [...by].map(([ws, cs]) => {
    const list = cs.sort((a, b) => a.name.localeCompare(b.name))
    const features = list.filter((c) => c.testing).map((c) => `${c.name}/testing`)
    return `cargo test --manifest-path ${path.join(ws, 'Cargo.toml')} ${list.map((c) => `-p ${c.name}`).join(' ')}${features.length ? ` --features ${features.join(',')}` : ''} --no-fail-fast`
  })
}

const isTest = (f: string) => /(^|\/)[^/]*Tests?\/|Tests?\.(swift|kt|java|m)$/.test(f) && /\.(swift|kt|java|m)$/.test(f) && !/__Snapshots__|PreviewTests/.test(f)

/** What the agent is told to run once nothing conflicts any more. `work`, `env`: the two sides, before the merge. */
export async function meetingTestsRule(dir: string, work: string, env: string, command: string): Promise<string> {
  const base = await mergeBase(dir, work, env).catch(() => null)
  const [ours, theirs] = base ? await Promise.all([changedFiles(dir, base, work), changedFiles(dir, base, env)]).catch(() => [[], []]) : [[], []]
  const cargo = sharedCrateTests(dir, ours, theirs)
  const rust = existsSync(path.join(dir, 'matrix-rust-sdk/Cargo.toml')) || existsSync(path.join(dir, 'Cargo.toml'))
  const files = [...new Set([...ours, ...theirs])].filter((f) => isTest(f) && existsSync(path.join(dir, f)))
  const run = cargo.length
    ? `Chạy đúng lệnh sau (crate cả hai phía cùng đổi): ${cargo.map((c) => `\`${c}\``).join(' · ')}.`
    : rust
      ? 'Hai phía không cùng đổi crate nào: chạy `cargo test --manifest-path … -p <crate>` cho crate có file bạn sửa.'
      : command
        ? `Lệnh test: \`${command}\`, lọc bằng \`-only-testing\` (nếu là xcodebuild) vào các bộ test gọi tới code phía kia đã đổi.${files.length ? ` File test hai phía đã thêm / sửa: ${files.slice(0, 40).map((f) => `\`${f}\``).join(', ')}${files.length > 40 ? ` … (còn ${files.length - 40})` : ''}.` : ''}`
        : 'Repo chưa đặt lệnh test: tự tìm lệnh test của repo và chạy các bộ test ở phần hai phía cùng đụng.'
  return [
    'Chạy test sau khi hết conflict và build được — BẮT BUỘC, compile được chưa đủ: một phía có thể viết test khẳng định hành vi mà phía kia đã chủ ý đổi, ở file không hề conflict; git và compiler đều không báo.',
    run,
    'Chạy foreground, timeout 600000 ms; hết giờ khi còn đang compile thì chạy lại cùng lệnh.',
    'Test fail: xem nó fail vì ghép sai (sửa code), hay vì hai phía muốn hai hành vi khác nhau. Trường hợp sau: tài liệu / comment của code nói rõ hành vi mới là chủ ý thì cập nhật test theo và ghi vào `resolutions` (state `extra`) cùng `impact` = `behavior`; không rõ thì `question` nêu 2 phương án. Không xoá, không bỏ qua, không nới lỏng test chỉ để pass. Test đã fail sẵn ở một phía trước khi merge thì ghi rõ, không sửa.',
  ].join(' ')
}
