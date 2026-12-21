'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState, useTransition } from 'react'

import { type FeatureSteps, type ItemKind, type ParentBranch, STEP_LABEL, STEPS_OF, type StepId, createParentCommands, parentBranchName, parentRule } from '@/lib/modules/coding/model'

import { BTN, CopyButton, INPUT } from '../../code-review/ui'
import { type SplitInfo, saveSplitAction, skipStepAction, splitInfoAction, unskipStepAction } from '../actions'
import { ConfirmDialog } from '../confirm'
import { Help } from '../help'

/** Document steps of a work kind the user may keep or skip (one shared document per work). */
const DOC_STEPS: StepId[] = ['analyze', 'investigate', 'spec', 'tdd']

interface Row {
  key: string
  title: string
  on: boolean
  kind: 'feature' | 'bugfix'
  /** repoId → branch ('' = this parent does not touch that repo). */
  branches: Record<string, string>
}

/**
 * «Mỗi task cha một nhánh riêng»: a batch of unrelated fixes (one crash per parent task) gets a feature / bugfix
 * branch per parent task, so each is released on its own. The user creates the branches (commands shown); the box
 * saves them, places the tasks under their parent, and lets the user pick which documents the work still needs.
 */
export function SplitButton({ featureId, kind, split, skipped }: { featureId: number; kind: ItemKind; split?: FeatureSteps['split']; skipped: NonNullable<FeatureSteps['skipped']> }) {
  const [open, setOpen] = useState(false)
  if (kind !== 'feature' && kind !== 'bugfix' && kind !== 'hotfix') return null
  const n = split?.parents.length ?? 0
  return (
    <>
      <button type="button" className={BTN + ' text-[12.5px]'} onClick={() => setOpen(true)}>
        {n ? `Nhánh theo task cha · ${n}` : 'Mỗi task cha một nhánh…'}
      </button>
      <Help text="Dùng khi việc gồm nhiều lỗi / phần độc lập (vd mỗi task cha sửa một crash): mỗi task cha có nhánh feature hoặc bugfix riêng, task con tách từ đó và PR về đó, để release riêng từng cái. Mở hộp để chọn — chưa lưu gì cho tới khi bấm Lưu." />
      {open && <SplitDialog featureId={featureId} kind={kind} skipped={skipped} onClose={() => setOpen(false)} />}
    </>
  )
}

function SplitDialog({ featureId, kind, skipped, onClose }: { featureId: number; kind: ItemKind; skipped: NonNullable<FeatureSteps['skipped']>; onClose: () => void }) {
  const router = useRouter()
  const [info, setInfo] = useState<SplitInfo | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [assign, setAssign] = useState<Record<number, string>>({})
  const [docs, setDocs] = useState<Record<string, boolean>>({})
  const [err, setErr] = useState('')
  const [busy, start] = useTransition()
  const docSteps = STEPS_OF[kind].filter((s) => DOC_STEPS.includes(s))

  // Read on open and on «Kiểm tra lại» only (Jira: two reads).
  const [round, setRound] = useState(0)
  const reload = () => setRound((n) => n + 1)
  useEffect(() => {
    start(async () => {
      const r = await splitInfoAction(featureId)
      if (!r.ok || !r.info) return setErr(r.message)
      const i = r.info
      setInfo(i)
      const have = new Map((i.split?.parents ?? []).map((p) => [p.key, p]))
      const keys = [...new Set([...i.parents.map((p) => p.key), ...have.keys()])]
      // «Kiểm tra lại» refreshes what is on origin and keeps what was typed.
      setRows((cur) =>
        cur.length
          ? cur
          : keys.map((key) => {
              const p = have.get(key)
              const j = i.parents.find((x) => x.key === key)
              const k: 'feature' | 'bugfix' = p?.kind ?? (j && /bug/i.test(j.type) ? 'bugfix' : kind === 'feature' ? 'feature' : 'bugfix')
              const title = p?.title || j?.title || ''
              // A repo is ticked when the parent already has a branch there, or one of its tasks works there.
              const used = new Set(i.tasks.filter((t) => t.parentKey === key).map((t) => t.repoId))
              return {
                key,
                title,
                // First time: ticked when it has tasks here (all of them when no task exists yet).
            on: Boolean(p) || (!i.split?.parents.length && (i.tasks.length === 0 || used.size > 0)),
                kind: k,
                branches: Object.fromEntries(i.repos.map((r) => [r.repoId, p ? (p.branches[r.repoId] ?? '') : used.size === 0 || used.has(r.repoId) ? parentBranchName(k, key, title, r.prefix) : ''])),
              }
            }),
      )
      setAssign((cur) => (Object.keys(cur).length ? cur : Object.fromEntries(i.tasks.filter((t) => t.state !== 'merged').map((t) => [t.id, t.parentKey]))))
      setDocs((cur) => (Object.keys(cur).length ? cur : Object.fromEntries(docSteps.map((s) => [s, !skipped[s]]))))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [featureId, round])

  const patch = (key: string, p: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...p } : r)))
  const setKind = (r: Row, k: 'feature' | 'bugfix') =>
    patch(r.key, {
      kind: k,
      branches: Object.fromEntries(Object.entries(r.branches).map(([id, b]) => [id, b ? parentBranchName(k, r.key, r.title, info?.repos.find((x) => x.repoId === id)?.prefix) : ''])),
    })
  const chosen = rows.filter((r) => r.on)
  const missing = info
    ? chosen.flatMap((r) =>
        Object.entries(r.branches)
          .filter(([id, b]) => b && !info.repos.find((x) => x.repoId === id)?.remote.includes(b))
          .map(([id, b]) => ({
            repo: info.repos.find((x) => x.repoId === id)?.name ?? id,
            branch: b,
          })),
      )
    : []
  const bad = info
    ? chosen.flatMap((r) =>
        Object.entries(r.branches)
          .filter(([id, b]) => b && !parentRule(r.kind, info.repos.find((x) => x.repoId === id)?.prefix).matches(b))
          .map(([id, b]) => `${r.key} · ${info.repos.find((x) => x.repoId === id)?.name}: ${b}`),
      )
    : []

  const save = () =>
    start(async () => {
      setErr('')
      const parents: ParentBranch[] = chosen.map((r) => ({
        key: r.key,
        title: r.title,
        kind: r.kind,
        branches: Object.fromEntries(Object.entries(r.branches).filter(([, b]) => b.trim())),
      }))
      const r = await saveSplitAction(featureId, parents, assign)
      if (!r.ok) return setErr(r.message)
      // Documents: only the ones whose choice changed.
      for (const s of docSteps) {
        const want = docs[s] ?? true
        if (want && skipped[s]) await unskipStepAction(featureId, s)
        if (!want && !skipped[s]) await skipStepAction(featureId, s, `Việc chia nhánh theo task cha (mỗi task cha một lỗi / phần độc lập) — không cần ${STEP_LABEL[s].toLowerCase()}.`)
      }
      router.refresh()
      onClose()
    })

  return (
    <ConfirmDialog
      title="Mỗi task cha một nhánh riêng"
      intro="Mỗi task cha có nhánh feature hoặc bugfix riêng: task con tách từ nhánh đó và PR về đó, đồng bộ master và lên môi trường tính riêng từng nhánh — release được từng task cha. Bạn tạo nhánh trên origin (lệnh bên dưới), app không tự tạo."
      rows={[]}
      error={err}
      busy={busy}
      warnings={[
        ...(bad.length ? [`Tên nhánh sai quy tắc: ${bad.join(', ')}`] : []),
        ...(missing.length ? [`${missing.length} nhánh chưa có trên origin — chạy lệnh tạo rồi bấm «Kiểm tra lại».`] : []),
      ]}
      actions={[
        { label: 'Kiểm tra lại', onClick: reload, disabled: busy },
        ...(info?.split?.parents.length
          ? [
              {
                label: 'Tắt (về một nhánh chung)',
                onClick: () =>
                  start(async () => {
                    const r = await saveSplitAction(featureId, [], Object.fromEntries((info?.tasks ?? []).filter((t) => t.state !== 'merged').map((t) => [t.id, ''])))
                    if (!r.ok) return setErr(r.message)
                    router.refresh()
                    onClose()
                  }),
                disabled: busy,
              },
            ]
          : []),
        {
          label: 'Lưu',
          primary: true,
          onClick: save,
          disabled: busy || !info || bad.length > 0 || missing.length > 0 || (chosen.length === 0 && !info?.split?.parents.length),
        },
      ]}
      onClose={onClose}
    >
      {!info ? (
        <span className="text-[12.5px] text-ink-3">{err || 'Đang đọc task cha trên Jira và nhánh trên origin…'}</span>
      ) : (
        <div className="flex min-w-0 flex-col gap-3 text-[12.5px]">
          {info.jiraError && <span className="text-warn">Không đọc được Jira ({info.jiraError}) — dùng task cha trong bản chia task.</span>}
          <section className="flex flex-col gap-2">
            <h3 className="text-[13px] font-semibold">Task cha và nhánh</h3>
            {rows.length === 0 && <span className="text-ink-3">Chưa thấy task cha của việc này trên Jira — tạo task cha (bước Chia task Jira) trước.</span>}
            {rows.map((r) => (
              <div key={r.key} className={'flex flex-col gap-1.5 rounded-md border px-3 py-2 ' + (r.on ? 'border-line-strong' : 'border-line opacity-60')}>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex min-w-0 flex-1 items-center gap-2">
                    <input type="checkbox" checked={r.on} onChange={(e) => patch(r.key, { on: e.target.checked })} />
                    <span className="font-mono">{r.key}</span>
                    <span className="min-w-0 truncate" title={r.title}>
                      {r.title}
                    </span>
                  </label>
                  <span role="radiogroup" aria-label={`Loại nhánh của ${r.key}`} className="flex overflow-hidden rounded-md border border-line">
                    {(['bugfix', 'feature'] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        role="radio"
                        aria-checked={r.kind === k}
                        disabled={!r.on}
                        onClick={() => setKind(r, k)}
                        className={'px-2 py-[2px] text-[11.5px] ' + (r.kind === k ? 'bg-accent-soft text-accent-ink' : 'text-ink-2 hover:text-ink')}
                      >
                        {k}
                      </button>
                    ))}
                  </span>
                </div>
                {r.on &&
                  info.repos.map((repo) => {
                    const b = r.branches[repo.repoId] ?? ''
                    const there = b && repo.remote.includes(b)
                    return (
                      <div key={repo.repoId} className="flex min-w-0 flex-col gap-1 pl-6">
                        <div className="flex min-w-0 items-center gap-2">
                          <label className="flex w-[130px] shrink-0 items-center gap-1.5 truncate">
                            <input
                              type="checkbox"
                              checked={Boolean(b)}
                              onChange={(e) =>
                                patch(r.key, {
                                  branches: {
                                    ...r.branches,
                                    [repo.repoId]: e.target.checked ? parentBranchName(r.kind, r.key, r.title, repo.prefix) : '',
                                  },
                                })
                              }
                            />
                            {repo.name}
                          </label>
                          {b ? (
                            <>
                              <input
                                value={b}
                                onChange={(e) =>
                                  patch(r.key, {
                                    branches: {
                                      ...r.branches,
                                      [repo.repoId]: e.target.value.trim(),
                                    },
                                  })
                                }
                                className={INPUT + ' min-w-0 flex-1 !py-1 font-mono text-[12px]'}
                                aria-label={`Nhánh ${r.key} ở ${repo.name}`}
                              />
                              <span className={'shrink-0 text-[11.5px] ' + (there ? 'text-good' : 'text-warn')}>{there ? '✓ có trên origin' : 'chưa có'}</span>
                            </>
                          ) : (
                            <span className="text-ink-3">không làm ở repo này</span>
                          )}
                        </div>
                        {b && !there && (
                          <div className="flex min-w-0 items-start gap-2">
                            <pre className="min-w-0 flex-1 overflow-x-auto rounded-md bg-ground px-2.5 py-1.5 font-mono text-[11.5px]">{createParentCommands(b)}</pre>
                            <CopyButton text={createParentCommands(b)} label="Copy lệnh" />
                          </div>
                        )}
                      </div>
                    )
                  })}
              </div>
            ))}
          </section>

          {info.tasks.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-[13px] font-semibold">Task đã có → thuộc task cha nào</h3>
              <p className="text-[12px] text-ink-3">
                Đoán theo task cha trên Jira, sửa được. Task chưa bắt đầu chuyển ngay; task đã có code sẽ hiện lệnh rebase sang nhánh mới ở khung «Code mới từ master». Task đã merge vào nhánh chung
                giữ nguyên ở đó.
              </p>
              {info.tasks.map((t) => {
                const repo = info.repos.find((x) => x.repoId === t.repoId)
                const options = chosen.filter((r) => r.branches[t.repoId])
                return (
                  <div key={t.id} className="flex items-center gap-2 border-t border-line pt-1.5 first-of-type:border-t-0">
                    <span className="min-w-0 flex-1 truncate" title={`${t.title}\n${t.branch} ← ${t.baseRef}`}>
                      <span className="font-mono">{t.key || t.branch}</span> · {repo?.name} · {t.title}
                    </span>
                    {t.state === 'merged' ? (
                      <span className="shrink-0 text-ink-3" title={`Đã merge vào ${t.baseRef}. Muốn release riêng thì cherry-pick commit của task sang nhánh task cha.`}>
                        đã merge vào {t.baseRef}
                      </span>
                    ) : (
                      <select
                        value={assign[t.id] ?? ''}
                        onChange={(e) => setAssign({ ...assign, [t.id]: e.target.value })}
                        className={INPUT + ' !w-[220px] shrink-0 !py-1 text-[12px]'}
                        aria-label={`Task cha của ${t.key || t.branch}`}
                      >
                        <option value="">Nhánh chung · {repo?.shared}</option>
                        {options.map((r) => (
                          <option key={r.key} value={r.key}>
                            {r.key} · {r.branches[t.repoId]}
                          </option>
                        ))}
                      </select>
                    )}
                    {t.started && t.state !== 'merged' && (assign[t.id] ?? '') !== (info.split?.parents.find((p) => p.branches[t.repoId] === t.baseRef)?.key ?? '') && (
                      <span className="shrink-0 text-[11.5px] text-warn">cần rebase</span>
                    )}
                  </div>
                )
              })}
            </section>
          )}

          {docSteps.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-[13px] font-semibold">Tài liệu của việc này</h3>
              <p className="text-[12px] text-ink-3">
                Chọn tài liệu còn cần (một bản chung cho cả việc). Bỏ chọn = bỏ qua bước đó, ghi thành quyết định trong thư mục chung; mở lại được ở chính bước đó.
              </p>
              <div className="flex flex-wrap gap-3">
                {docSteps.map((s) => (
                  <label key={s} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={docs[s] ?? true} onChange={(e) => setDocs({ ...docs, [s]: e.target.checked })} />
                    {STEP_LABEL[s]}
                  </label>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </ConfirmDialog>
  )
}
