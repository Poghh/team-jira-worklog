'use client'

import { useEffect, useState, useTransition } from 'react'

import { type RepoPreset, isGitlabWeb, repoWeb, webBase } from '@/lib/modules/code-review/model'

import { type CarryCandidate, type ComposedPr, carryoverAction, carryoverCandidatesAction, carryoverForAction, composePrAction, listBranchesAction, writePrAction } from '../actions'
import { BTN, BTN_PRI, BranchPicker, CARD, CopyButton, INPUT, SLABEL } from '../ui'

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
  const [lang, setLang] = useState<'vi' | 'en'>('vi')
  useEffect(() => {
    try {
      const v = localStorage.getItem('cr:pr-lang')
      if (v === 'vi' || v === 'en') setLang(v)
    } catch {}
  }, [])

  useEffect(() => {
    if (open && !cands) void carryoverCandidatesAction(itemId).then(setCands)
  }, [open, cands, itemId])

  const make = (n: number) =>
    start(async () => {
      setMsg('')
      const r = await carryoverAction(itemId, n, lang)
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
            <select
              aria-label="Ngôn ngữ"
              value={lang}
              onChange={(e) => {
                const v = e.target.value as 'vi' | 'en'
                setLang(v)
                try {
                  localStorage.setItem('cr:pr-lang', v)
                } catch {}
              }}
              className="h-[30px] rounded-md border border-line bg-surface px-2 text-[12.5px]"
            >
              <option value="vi">Tiếng Việt</option>
              <option value="en">Tiếng Anh</option>
            </select>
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
/** GitHub / GitLab fill title and description of a new PR / MR from these query params; the user still clicks Create. */
const compareUrl = (repo: string, base: string, head: string, title: string, body: string, label = '') =>
  isGitlabWeb(repo)
    ? // GitLab takes labels by id only: the label is set on the MR page.
      `${webBase(repo)}/merge_requests/new?${new URLSearchParams({ 'merge_request[source_branch]': head, 'merge_request[target_branch]': base, 'merge_request[title]': title, ...(body ? { 'merge_request[description]': body } : {}) })}`
    : `https://github.com/${repo}/compare/${seg(base)}...${seg(head)}?expand=1&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}${label ? `&labels=${encodeURIComponent(label)}` : ''}`
/** Browsers and GitHub cut very long URLs; past this, copy the text instead. */
const URL_MAX = 7000

/**
 * Before the PR exists: title, description, label and checks by the team's PR
 * rules — Copilot reviews a PR the moment it opens, so everything must be in
 * the description from the start. Ends at GitHub's "Open a pull request" page
 * with it all filled in; the reviewer clicks Create there. Nothing is created here.
 */
export function PrComposer({ repos }: { repos: RepoPreset[] }) {
  const withGh = repos.filter((r) => repoWeb(r))
  const [repoId, setRepoId] = useState(withGh[0]?.id ?? '')
  const repo = withGh.find((r) => r.id === repoId)
  const [branches, setBranches] = useState<string[]>([])
  const [head, setHead] = useState('')
  const [base, setBase] = useState('ctalk/develop')
  const [oldPr, setOldPr] = useState('')
  /** Carried over when switching to the resolve branch: its PR's description lists them. */
  const [conflictFiles, setConflictFiles] = useState<string[]>([])
  // Opened from the Coding module with ?view=carry&repo=…&head=…&base=…: start on that branch pair.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const r = q.get('repo')
    if (r && withGh.some((x) => x.id === r)) setRepoId(r)
    if (q.get('head')) setHead(q.get('head') ?? '')
    if (q.get('base')) setBase(q.get('base') ?? '')
    if (q.get('draft') === '1') setDraftPr(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  /** Opened from the Coding module to open the PR as a draft (code review before the hand tests). */
  const [draftPr, setDraftPr] = useState(false)
  const [pr, setPr] = useState<ComposedPr | null>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [carry, setCarry] = useState('')
  const [withTemplate, setWithTemplate] = useState(true)
  const [prev, setPrev] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const [lang, setLang] = useState<'vi' | 'en'>('vi')
  /** The language the current skeleton was composed in. */
  const [composedLang, setComposedLang] = useState<'vi' | 'en'>('vi')
  const [writing, setWriting] = useState(false)
  const [writeMsg, setWriteMsg] = useState('')
  /** Title and description before Claude rewrote them, for "Hoàn tác". */
  const [undo, setUndo] = useState<{ title: string; body: string } | null>(null)

  const [branchesLoading, setBranchesLoading] = useState(false)
  useEffect(() => {
    if (!repoId) return
    let live = true
    setBranches([])
    setBranchesLoading(true)
    void listBranchesAction(repoId, false).then((r) => {
      if (!live) return
      setBranches(r.branches)
      setBranchesLoading(false)
    })
    return () => {
      live = false
    }
  }, [repoId])
  useEffect(() => {
    try {
      const v = localStorage.getItem('cr:pr-lang')
      if (v === 'vi' || v === 'en') setLang(v)
    } catch {}
  }, [])

  const write = async () => {
    setWriting(true)
    setWriteMsg('')
    const r = await writePrAction({ repoId, head, base, oldPr, conflictFiles: /\/resolve\//.test(head) ? conflictFiles : [], lang })
    setWriting(false)
    if (!r.ok || !r.title || !r.body) {
      setWriteMsg(r.message)
      return
    }
    setUndo({ title, body })
    setTitle(r.title)
    setBody(r.body)
    setWriteMsg(`Claude đã viết lại${r.cost ? ` · ~$${r.cost.toFixed(2)}` : ''} — đọc lại và sửa nếu cần.`)
  }

  const compose = () =>
    start(async () => {
      setMsg('')
      const r = await composePrAction({ repoId, head, base, oldPr, conflictFiles: /\/resolve\//.test(head) ? conflictFiles : [], lang })
      if (!r.ok || !r.pr) {
        setPr(null)
        setMsg(r.message)
        return
      }
      setPr(r.pr)
      setComposedLang(lang)
      setTitle(r.pr.title)
      setBody(r.pr.body)
      setCarry('')
      setUndo(null)
      setWriteMsg('')
    })

  /** "Đã review ở PR trước" for one or more earlier PRs, appended under the description. */
  const addCarry = (numbers: number[]) =>
    start(async () => {
      const parts: string[] = []
      const errors: string[] = []
      for (const n of numbers) {
        const r = await carryoverForAction({ repoId, prevNumber: n, base, lang })
        if (r.ok && r.markdown) parts.push(r.markdown.replace(/^## (.+)$/m, (_, h) => `## ${h} (#${n})`))
        else errors.push(`#${n}: ${r.message}`)
      }
      setCarry((c) => [c, ...parts].filter(Boolean).join('\n\n'))
      setMsg(errors.length ? `Không lấy được: ${errors.join(' · ')}` : parts.length ? `Đã thêm ${parts.length} phần "đã chốt".` : '')
    })

  if (!withGh.length) return <div className={CARD + ' text-[12.5px] text-ink-2'}>Chưa có repo nào gắn GitHub trong Cấu hình.</div>

  const full = [body, carry, withTemplate && pr?.template ? `---\n\n${pr.template}` : ''].filter(Boolean).join('\n\n')
  const url = repo && pr ? compareUrl(repoWeb(repo), base, head, title, full, pr.plan.label) : ''
  // Vietnamese text grows ~6–9× once URL-encoded, so a long description cannot ride in the link: open the page
  // with the title and label only, and put the description on the clipboard to paste.
  const short = repo && pr ? compareUrl(repoWeb(repo), base, head, title, '', pr.plan.label).replace('&body=', '') : ''
  const fits = !!url && url.length <= URL_MAX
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
        <div className="grid gap-2.5 md:grid-cols-[180px_1fr_1fr_150px]">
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
          <div className="flex flex-col gap-1 text-[12px] text-ink-2">
            Nhánh nguồn (head)
            <BranchPicker value={head} onChange={setHead} options={branches} loading={branchesLoading} ariaLabel="Nhánh nguồn (head)" placeholder="gõ để tìm, vd VT-245" />
          </div>
          <div className="flex flex-col gap-1 text-[12px] text-ink-2">
            Merge vào (base)
            <BranchPicker value={base} onChange={setBase} options={branches} loading={branchesLoading} ariaLabel="Merge vào (base)" placeholder="ctalk/develop · develop · staging" />
          </div>
          <label className="flex flex-col gap-1 text-[12px] text-ink-2">
            Ngôn ngữ mô tả
            <select
              value={lang}
              onChange={(e) => {
                const v = e.target.value as 'vi' | 'en'
                setLang(v)
                try {
                  localStorage.setItem('cr:pr-lang', v)
                } catch {}
              }}
              className={INPUT}
            >
              <option value="vi">Tiếng Việt</option>
              <option value="en">Tiếng Anh</option>
            </select>
          </label>
        </div>
        {pr && composedLang !== lang && <p className="text-[12px] text-warn">Đã đổi ngôn ngữ — bấm “Soạn lại” để soạn khung mô tả bằng {lang === 'en' ? 'tiếng Anh' : 'tiếng Việt'}.</p>}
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
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-accent/40 bg-accent-soft/40 px-3 py-2.5">
              <div className="min-w-0 flex-1 text-[12.5px]">
                <div className="font-medium text-ink">Nhờ Claude viết tiêu đề và mô tả</div>
                <div className="text-[11.5px] text-ink-3">Đọc commit, diff và ticket rồi điền khung theo quy tắc. Các mục không suy ra được từ code (ảnh chụp, nguyên nhân lỗi…) để lại cho bạn.</div>
              </div>
              <span className="text-[12px] text-ink-3">{lang === 'en' ? 'Tiếng Anh' : 'Tiếng Việt'}</span>
              <button type="button" className={BTN_PRI + ' inline-flex items-center gap-1.5'} disabled={writing || busy} onClick={() => void write()}>
                {writing && <span className="size-3 animate-spin rounded-full border-2 border-white border-t-transparent" />}
                {writing ? 'Claude đang đọc diff và viết…' : undo ? 'Viết lại' : 'Claude viết'}
              </button>
              {undo && !writing && (
                <button
                  type="button"
                  className={BTN}
                  onClick={() => {
                    setTitle(undo.title)
                    setBody(undo.body)
                    setUndo(null)
                    setWriteMsg('Đã trả lại bản trước.')
                  }}
                >
                  Hoàn tác
                </button>
              )}
              {writeMsg && <p className="w-full text-[12px] text-ink-2">{writeMsg}</p>}
              {writing && <p className="w-full text-[11.5px] text-ink-3">Thường mất 30 giây – 2 phút tuỳ độ lớn của PR.</p>}
            </div>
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
            {draftPr && (
              <div className="rounded-md border border-accent/40 bg-accent-soft px-3 py-1.5 text-[12.5px]">
                Tạo PR dạng <b>Draft</b>: trên trang GitHub bấm mũi tên cạnh nút «Create pull request» → chọn <b>«Create draft pull request»</b>. Task còn case test manual — chuyển Ready for review sau khi test xong.
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
              {fits ? (
                <a href={url} target="_blank" rel="noreferrer" className={BTN_PRI}>
                  Mở trang tạo PR trên GitHub ↗
                </a>
              ) : short ? (
                <>
                  <a
                    href={short}
                    target="_blank"
                    rel="noreferrer"
                    className={BTN_PRI}
                    onClick={() => void navigator.clipboard?.writeText(full).catch(() => {})}
                    title="Mô tả dài quá để điền qua link: trang GitHub mở với tiêu đề + label, mô tả được copy sẵn — dán (⌘V) vào ô mô tả"
                  >
                    Mở trang tạo PR trên GitHub (mô tả đã copy) ↗
                  </a>
                  <span className="w-full text-[12px] text-ink-2">Mô tả dài quá để điền qua link: bấm nút sẽ copy sẵn mô tả — trên GitHub dán (⌘V) vào ô mô tả.</span>
                </>
              ) : null}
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
            <ConflictCard
              pr={pr}
              base={base}
              onUseResolve={(branch) => {
                setConflictFiles(pr.conflicts?.files ?? [])
                setHead(branch)
                setPr(null)
                setMsg(`Đã đổi nhánh nguồn sang ${branch} — push nhánh này lên rồi bấm Soạn PR.`)
              }}
            />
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

/** Predicted conflicts with the base, and the rules' way out (§5): the resolve branch to create. */
function ConflictCard({ pr, base, onUseResolve }: { pr: ComposedPr; base: string; onUseResolve: (branch: string) => void }) {
  const c = pr.conflicts
  if (!c) {
    return (
      <section className={CARD + ' !px-4 !py-3.5 text-[12px] text-ink-3'}>
        <h3 className={SLABEL + ' mb-1'}>Conflict</h3>
        Chưa kiểm tra được — clone local chưa có một trong hai nhánh (bấm git fetch ở form review nhánh).
      </section>
    )
  }
  if (!c.files.length) {
    return (
      <section className={CARD + ' flex flex-col gap-1 !px-4 !py-3.5 text-[12.5px]'}>
        <h3 className={SLABEL}>Conflict</h3>
        <span className="font-medium text-good">✓ Không thấy conflict với {base}</span>
        {c.maybe.length > 0 && (
          <span className="text-[11.5px] text-ink-3" title={c.maybe.join('\n')}>
            {c.maybe.length} file cả hai bên cùng sửa nhưng ở chỗ khác nhau — git thường tự gộp được.
          </span>
        )}
      </section>
    )
  }
  const r = pr.resolve
  return (
    <section className="flex flex-col gap-2 rounded-[10px] border border-crit bg-crit-soft px-4 py-3.5 text-[12.5px]">
      <h3 className="font-semibold text-crit">Có thể conflict với {base} · {c.files.length} file</h3>
      <ul className="flex max-h-[140px] flex-col gap-0.5 overflow-y-auto font-mono text-[11.5px] text-ink-2">
        {c.files.map((f) => (
          <li key={f} className="truncate" title={f}>
            {f}
          </li>
        ))}
      </ul>
      {r?.kind === 'branch' ? (
        <div className="flex flex-col gap-2 border-t border-crit/30 pt-2">
          <div className="text-ink-2">Theo quy tắc, tạo nhánh resolve riêng:</div>
          <div className="flex items-center gap-1.5">
            <code className="min-w-0 flex-1 truncate rounded bg-ground px-2 py-1 font-mono text-[12px] text-ink" title={r.branch}>
              {r.branch}
            </code>
            <CopyButton text={r.branch} label="Copy" />
          </div>
          <pre className="overflow-x-auto rounded bg-ground px-2 py-1.5 font-mono text-[11px] leading-relaxed text-ink">{r.commands}</pre>
          <div className="flex flex-wrap items-center gap-1.5">
            <CopyButton text={r.commands} label="Copy lệnh" />
            <button type="button" className={BTN} onClick={() => onUseResolve(r.branch)} title="Sau khi đã push nhánh resolve">
              Soạn PR từ nhánh resolve
            </button>
          </div>
          <p className="text-[11.5px] text-ink-3">{r.note}</p>
        </div>
      ) : (
        r && <p className="border-t border-crit/30 pt-2 text-ink-2">{r.note}</p>
      )}
      <p className="text-[11px] text-ink-3">Dự đoán từ các đoạn code cả hai nhánh cùng sửa — GitHub báo chính xác sau khi PR được tạo.</p>
    </section>
  )
}
