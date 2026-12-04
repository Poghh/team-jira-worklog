'use client'

import { useEffect, useState, useTransition } from 'react'

import type { RepoPreset } from '@/lib/modules/code-review/model'

import { type CarryCandidate, type ComposedPr, carryoverAction, carryoverCandidatesAction, carryoverForAction, composePrAction, listBranchesAction } from '../actions'
import { BTN, BTN_PRI, CARD, CopyButton, INPUT, SLABEL } from '../ui'

/**
 * For a PR that carries already-reviewed code to another branch (ctalk/develop
 * → develop → staging): a description section listing what was settled on the
 * earlier PR, to copy and paste on GitHub. The app reads; it never edits the PR.
 */
export function CarryoverCard({ itemId }: { itemId: number }) {
  const [open, setOpen] = useState(false)
  const [cands, setCands] = useState<CarryCandidate[] | null>(null)
  const [typed, setTyped] = useState('')
  const [md, setMd] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()

  useEffect(() => {
    if (open && !cands) void carryoverCandidatesAction(itemId).then(setCands)
  }, [open, cands, itemId])

  const make = (n: number) =>
    start(async () => {
      setMsg('')
      const r = await carryoverAction(itemId, n)
      if (r.ok && r.markdown) {
        setMd(r.markdown)
        setMsg(`${r.count} điểm từ PR #${n} — sửa lại nếu cần rồi copy vào mô tả PR.`)
      } else {
        setMsg(r.message)
      }
    })

  return (
    <div className={CARD + ' flex flex-col gap-2.5'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={SLABEL}>Mô tả PR: điểm đã chốt ở PR trước</h2>
        <span className="text-[12px] text-ink-3">để Copilot / người review biết chỗ nào đã trao đổi, khi đưa code lên develop / staging</span>
        <button type="button" className={BTN + ' ml-auto'} onClick={() => setOpen((v) => !v)}>
          {open ? 'Đóng' : 'Tạo đoạn mô tả'}
        </button>
      </div>
      {open && (
        <>
          <p className="text-[12px] text-ink-2">
            Chọn PR trước đó (vd PR đã merge vào <code className="font-mono">ctalk/develop</code>). App đọc các thread đã trả lời / resolve trên PR đó và các finding đã bỏ qua, rồi
            soạn đoạn markdown để bạn dán vào mô tả PR này. Không gửi gì lên GitHub.
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {cands === null && <span className="text-[12px] text-ink-3">Đang tìm PR liên quan…</span>}
            {cands?.map((c) => (
              <button key={c.number} type="button" className={BTN} disabled={busy} onClick={() => make(c.number)} title={c.title}>
                #{c.number}
                {c.baseRef && <span className="text-ink-3"> → {c.baseRef}</span>}
                {c.why && <span className="text-ink-3"> · {c.why}</span>}
              </button>
            ))}
            <span className="flex items-center gap-1.5">
              <input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder="hoặc gõ số PR"
                aria-label="Số PR trước đó"
                className={INPUT + ' !w-[130px]'}
                onKeyDown={(e) => e.key === 'Enter' && Number(typed.replace(/^#/, '')) && make(Number(typed.replace(/^#/, '')))}
              />
              <button type="button" className={BTN_PRI} disabled={busy || !Number(typed.replace(/^#/, ''))} onClick={() => make(Number(typed.replace(/^#/, '')))}>
                {busy ? 'Đang đọc…' : 'Tạo'}
              </button>
            </span>
          </div>
          {msg && <p className="text-[12px] text-ink-2">{msg}</p>}
          {md && (
            <>
              <textarea value={md} onChange={(e) => setMd(e.target.value)} rows={Math.min(22, md.split('\n').length + 2)} className={INPUT + ' font-mono text-[12px] leading-relaxed'} />
              <div className="flex items-center gap-2">
                <CopyButton text={md} label="Copy markdown" className={BTN_PRI} />
                <span className="text-[12px] text-ink-3">Dán vào mô tả PR trên GitHub (Edit ở đầu PR).</span>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}

const seg = (ref: string) => ref.split('/').map(encodeURIComponent).join('/')
/** GitHub fills title and description of a new PR from these query params; the user still clicks Create. */
const compareUrl = (repo: string, base: string, head: string, title: string, body: string, label = '') =>
  `https://github.com/${repo}/compare/${seg(base)}...${seg(head)}?expand=1&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}${label ? `&labels=${encodeURIComponent(label)}` : ''}`
/** Browsers and GitHub cut very long URLs; past this, copy the text instead. */
const URL_MAX = 7000

/**
 * Before the PR exists: title, description, label and checks by the team's PR
 * rules — Copilot reviews a PR the moment it opens, so everything must be in
 * the description from the start. Ends at GitHub's "Open a pull request" page
 * with it all filled in; the reviewer clicks Create there. Nothing is created here.
 */
export function PrComposer({ repos }: { repos: RepoPreset[] }) {
  const withGh = repos.filter((r) => r.githubRepo)
  const [repoId, setRepoId] = useState(withGh[0]?.id ?? '')
  const repo = withGh.find((r) => r.id === repoId)
  const [branches, setBranches] = useState<string[]>([])
  const [head, setHead] = useState('')
  const [base, setBase] = useState('ctalk/develop')
  const [oldPr, setOldPr] = useState('')
  const [pr, setPr] = useState<ComposedPr | null>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [carry, setCarry] = useState('')
  const [withTemplate, setWithTemplate] = useState(true)
  const [prev, setPrev] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()

  useEffect(() => {
    if (!repoId) return
    void listBranchesAction(repoId, false).then((r) => setBranches(r.branches))
  }, [repoId])

  const compose = () =>
    start(async () => {
      setMsg('')
      const r = await composePrAction({ repoId, head, base, oldPr })
      if (!r.ok || !r.pr) {
        setPr(null)
        setMsg(r.message)
        return
      }
      setPr(r.pr)
      setTitle(r.pr.title)
      setBody(r.pr.body)
      setCarry('')
    })

  /** "Đã review ở PR trước" for one or more earlier PRs, appended under the description. */
  const addCarry = (numbers: number[]) =>
    start(async () => {
      const parts: string[] = []
      const errors: string[] = []
      for (const n of numbers) {
        const r = await carryoverForAction({ repoId, prevNumber: n, base })
        if (r.ok && r.markdown) parts.push(r.markdown.replace('## Đã review ở PR trước', `## Đã review ở PR trước (#${n})`))
        else errors.push(`#${n}: ${r.message}`)
      }
      setCarry((c) => [c, ...parts].filter(Boolean).join('\n\n'))
      setMsg(errors.length ? `Không lấy được: ${errors.join(' · ')}` : parts.length ? `Đã thêm ${parts.length} phần "đã chốt".` : '')
    })

  if (!withGh.length) return <div className={CARD + ' text-[12.5px] text-ink-2'}>Chưa có repo nào gắn GitHub trong Cấu hình.</div>

  const full = [body, carry, withTemplate && pr?.template ? `---\n\n${pr.template}` : ''].filter(Boolean).join('\n\n')
  const url = repo && pr ? compareUrl(repo.githubRepo, base, head, title, full, pr.plan.label) : ''
  const sizeCls = pr?.size?.level === 'Quá lớn' ? 'text-crit' : pr?.size?.level === 'Lớn' ? 'text-warn' : pr?.size?.level === 'Không áp dụng' ? 'text-ink-2' : 'text-good'

  return (
    <div className="flex flex-col gap-4">
      <div className={CARD + ' flex flex-col gap-3'}>
        <p className="text-[12.5px] text-ink-2">
          Soạn tiêu đề, mô tả, label theo{' '}
          <a href="https://ossworks.atlassian.net/wiki/x/FQzpGg" target="_blank" rel="noreferrer" className="text-accent-ink hover:underline">
            Git &amp; Task Management Rules ↗
          </a>
          . Copilot review ngay lúc PR được tạo, nên mô tả phải đủ từ đầu. App chỉ đọc GitHub / Jira / repo — bạn tự bấm Create trên GitHub.
        </p>
        <datalist id="compose-branches">
          {branches.map((b) => (
            <option key={b} value={b} />
          ))}
        </datalist>
        <div className="grid gap-2.5 md:grid-cols-[180px_1fr_1fr]">
          <label className="flex flex-col gap-1 text-[12px] text-ink-2">
            Repo
            <select value={repoId} onChange={(e) => setRepoId(e.target.value)} className={INPUT}>
              {withGh.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-ink-2">
            Nhánh nguồn (head)
            <input list="compose-branches" value={head} onChange={(e) => setHead(e.target.value)} placeholder="ctalk/bugfix/VT-245" className={INPUT} />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-ink-2">
            Merge vào (base)
            <input list="compose-branches" value={base} onChange={(e) => setBase(e.target.value)} placeholder="ctalk/develop · develop · staging" className={INPUT} />
          </label>
        </div>
        {/\/resolve\//.test(head) && (
          <label className="flex flex-col gap-1 text-[12px] text-ink-2">
            Link PR cũ bị conflict
            <input value={oldPr} onChange={(e) => setOldPr(e.target.value)} placeholder="https://github.com/…/pull/123" className={INPUT} />
          </label>
        )}
        <div className="flex items-center gap-2">
          <button type="button" className={BTN_PRI} disabled={busy || !head.trim() || !base.trim()} onClick={compose}>
            {busy ? 'Đang đọc commit, Jira…' : pr ? 'Soạn lại' : 'Soạn PR'}
          </button>
          {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
        </div>
      </div>

      {pr && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className={CARD + ' flex flex-col gap-3'}>
            <label className="flex flex-col gap-1 text-[12px] text-ink-2">
              Tiêu đề
              <input value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT + ' text-[13.5px] font-medium'} />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-ink-2">
              Mô tả — điền các chỗ <code className="font-mono">{'<!-- … -->'}</code>
              <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={Math.min(24, body.split('\n').length + 2)} className={INPUT + ' font-mono text-[12px] leading-relaxed'} />
            </label>
            {carry && (
              <label className="flex flex-col gap-1 text-[12px] text-ink-2">
                Đã chốt ở PR trước
                <textarea value={carry} onChange={(e) => setCarry(e.target.value)} rows={Math.min(16, carry.split('\n').length + 2)} className={INPUT + ' font-mono text-[12px] leading-relaxed'} />
              </label>
            )}
            {pr.template && (
              <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
                <input type="checkbox" checked={withTemplate} onChange={(e) => setWithTemplate(e.target.checked)} />
                Kèm mẫu PR của repo (checklist) ở cuối — GitHub không tự thêm mẫu khi mô tả đã điền sẵn
              </label>
            )}
            <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
              {url && url.length <= URL_MAX ? (
                <a href={url} target="_blank" rel="noreferrer" className={BTN_PRI}>
                  Mở trang tạo PR trên GitHub ↗
                </a>
              ) : (
                <span className="text-[12px] text-warn">Mô tả dài quá để điền qua link — copy tiêu đề và mô tả rồi dán vào GitHub.</span>
              )}
              <CopyButton text={title} label="Copy tiêu đề" />
              <CopyButton text={full} label="Copy mô tả" />
            </div>
          </div>

          <aside className="flex flex-col gap-3">
            <section className={CARD + ' flex flex-col gap-2 !px-4 !py-3.5 text-[12.5px]'}>
              <h3 className={SLABEL}>Theo quy tắc</h3>
              <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
                <span className="text-ink-3">Loại PR</span>
                <span>{KIND_LABEL[pr.plan.kind]}</span>
                <span className="text-ink-3">Label</span>
                <span>{pr.plan.label ? <code className="rounded bg-surface-2 px-1.5 font-mono text-[11.5px]">{pr.plan.label}</code> : 'không gắn'}</span>
                <span className="text-ink-3">Approve</span>
                <span>{pr.plan.approvals}</span>
                <span className="text-ink-3">Cách merge</span>
                <span>{pr.plan.merge}</span>
                {pr.size && (
                  <>
                    <span className="text-ink-3">Kích thước</span>
                    <span>
                      <span className={'font-medium ' + sizeCls}>{pr.size.level}</span> · {pr.size.lines} dòng · {pr.size.files} file
                      {pr.size.note && <span className="block text-[11.5px] text-ink-3">{pr.size.note}</span>}
                    </span>
                  </>
                )}
                <span className="text-ink-3">Commit</span>
                <span>{pr.commits}</span>
              </div>
              {!pr.size && <p className="text-[11.5px] text-ink-3">Chưa đo được kích thước — clone local chưa có nhánh này (bấm git fetch ở form review nhánh).</p>}
            </section>
            {pr.plan.warnings.length > 0 && (
              <section className="flex flex-col gap-1.5 rounded-[10px] border border-warn bg-warn-soft px-4 py-3 text-[12.5px] text-warn">
                <h3 className="font-semibold">Cần xem lại</h3>
                <ul className="flex list-disc flex-col gap-1 pl-4 text-ink-2">
                  {pr.plan.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </section>
            )}
            <section className={CARD + ' flex flex-col gap-2 !px-4 !py-3.5 text-[12.5px]'}>
              <h3 className={SLABEL}>Đã chốt ở PR trước</h3>
              <p className="text-[11.5px] text-ink-3">Thêm các thread đã trả lời / resolve của PR trước để Copilot không quét lại.</p>
              {pr.carried.length > 0 && (
                <button type="button" className={BTN + ' self-start'} disabled={busy} onClick={() => addCarry(pr.carried.slice(0, 8))}>
                  Thêm từ {Math.min(8, pr.carried.length)} PR được đưa lên
                </button>
              )}
              <span className="flex items-center gap-1.5">
                <input value={prev} onChange={(e) => setPrev(e.target.value)} placeholder="số PR, vd 2062" aria-label="Số PR trước đó" className={INPUT + ' !w-[140px]'} />
                <button type="button" className={BTN} disabled={busy || !Number(prev.replace(/^#/, ''))} onClick={() => addCarry([Number(prev.replace(/^#/, ''))])}>
                  Thêm
                </button>
              </span>
            </section>
          </aside>
        </div>
      )}
    </div>
  )
}

const KIND_LABEL: Record<ComposedPr['plan']['kind'], string> = {
  work: 'PR làm việc → ctalk/develop',
  subtask: 'Task con → nhánh cha',
  hotfix: 'Hotfix',
  resolve: 'Nhánh resolve conflict',
  env: 'PR môi trường',
}
