'use client'

import { TASK_STATE_LABEL } from '@/lib/modules/coding/model'

import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useRef, useTransition, useState } from 'react'

import type { Screen } from '@/lib/modules/coding/model'
import type { SketchState } from '@/lib/modules/coding/runner'

import { BACK_BTN, BTN, BTN_PRI, CARD, Markdown } from '../../../code-review/ui'
import { acknowledgeChainAction, recheckMockupAction, seenMockupCheckAction, placeMockupsAction, chooseSketchAction, mockupScreenAction, setNoMockupAction, sketchAction, sketchStatesAction, talkAction, tieMockupScreenAction, dropMockupRuleAction, rulesReviewAction } from '../../actions'
import { AnswerQuestions, DocChange, HeldChanges } from '../../doc-change'
import { MockupAsk } from '../feature'
import { Help } from '../../help'
import { ZoomImg } from '../../zoom'
import { shotLabel } from '../../shot-label'
import { usePoll } from '../../use-poll'

const STATUS = {
  missing: { cls: 'bg-crit-soft text-crit', text: 'thiếu mockup' },
  unplaced: { cls: 'bg-warn-soft text-warn', text: 'có ảnh — chưa chèn vào mô tả chức năng' },
  done: { cls: 'bg-good-soft text-good', text: '✓ mockup đã chốt, đã vào tài liệu' },
  skipped: { cls: 'bg-surface-2 text-ink-2', text: 'không cần mockup' },
} as const

/** A screen's mockup page: the full description, its images so far, and what to send the mockup agent. */
export function MockupScreen({
  feature: f,
  app,
  screen: sc,
  status,
  images,
  task,
  sketch,
  sketching,
  slug,
  peers = [],
  loose = [],
  rules,
  codeAsk = null,
  sketchAskDone = false,
  shotOpts = [],
  unplaced = [],
  placing = null,
  codedSince = false,
  changed = false,
  descChange = null,
  redo = null,
  check = null,
  verdict = null,
  imagesBehind = '',
  versions = {},
}: {
  /** Came from the warning «description changed after the mockup was merged»: guide to redo it. */
  changed?: boolean
  /** The description changed after the app's mockup was merged, in a part naming this screen: the changed lines; taskId = the merged mockup task. */
  descChange?: { taskId: number; diff: string; sections: string[]; screens: string[]; coder: string } | null
  /** A newer mockup task of this screen whose turn is over (review: shots to look at and settle) or never started. */
  redo?: { taskId: number; state: 'review' | 'not-started' } | null
  /** The agent's check of the change (it decides, not the user): not run yet, running, or failed. */
  check?: { taskId: number; state: 'pending' | 'running' | 'failed'; error?: string } | null
  /** What the agent concluded for this screen, until the user marks it read. */
  verdict?: { taskId: number; verdict: 'same' | 'redo'; why: string; changes: string[]; at: string; acted?: 'ack' | 'redo' } | null
  feature: { id: number; jiraKey: string; title: string }
  app: { repoId: string; name: string }
  screen: Screen
  status: keyof typeof STATUS
  images: string[]
  task: { id: number; title: string; state: string; docCrs: Record<string, { id: string; base: string }> } | null
  sketch: SketchState | null
  sketching: false | 'running' | 'queued'
  slug: string
  /** Screens the work's other app already sketched and chose (same name first). */
  peers?: PeerChosen[]
  /** Images the mockup agent drew under a screen name of its own, not tied to any screen yet. */
  loose?: Array<{ taskId: number; slug: string; screen: string; title: string; image: string }>
  /** The app's shared mockup rules; `pending`: settled after this screen was. */
  rules?: { taskId: number; all: MockupRuleView[]; pending: MockupRuleView[]; slugs: string[] }
  /** The mockup agent's question at the end of its turn (code mockup), about this screen. */
  codeAsk?: { taskId: number; question: string; options: string[]; summary: string } | null
  /** The screen went on to be coded after the sketch agent's last questions. */
  sketchAskDone?: boolean
  /** The mockup options of the screen's images (state titles for the captions). */
  /** Final images that exist but the functional description does not show yet. */
  unplaced?: string[]
  /** The description's agent asked to put the images in, and where that stands. */
  /** Sent to be coded after the sketch's last change. */
  codedSince?: boolean
  /** When the sketch last changed, if after the screen's images were shot ('' = the images are up to date). */
  imagesBehind?: string
  /** Each image's last change, for `&v=` in its URL (a re-shot image under the same name shows anew). */
  versions?: Record<string, number>
  placing?: { taskId: number; state: 'queued' | 'running' | 'done' | 'failed' } | null
  shotOpts?: Array<{ slug: string; option: string; title?: string; states?: Array<{ key: string; title: string }> }>
}) {
  const router = useRouter()
  const taskHref = useTaskHref()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState('')
  // Just sent to the sketch agent: the box hides until the new sketches come back.
  const [sent, setSent] = useState<'' | 'running' | 'queued'>('')
  const at = sketch?.at ?? ''
  useEffect(() => setSent(''), [at])
  // A turn that ended without a new sketch (failed / stopped) also ends the wait.
  const was = useRef(sketching)
  useEffect(() => {
    if (was.current && !sketching) setSent('')
    was.current = sketching
  }, [sketching])
  // The sketch option open in the detail view.
  const [open, setOpen] = useState('')
  const brief = [`Màn: ${sc.name} (${sc.change === 'new' ? 'mới' : 'chỉnh sửa'})`, sc.what, sc.states.length ? `Trạng thái cần hình: ${sc.states.join('; ')}` : '', sc.reach ? `Vào tới màn: ${sc.reach}` : ''].filter(Boolean).join('\n')
  const img = (n: string) => `/api/coding/file?featureId=${f.id}&rel=${encodeURIComponent(`docs/mockups/${n}`)}${versions[n] ? `&v=${versions[n]}` : ''}`
  const file = (rel: string) => `/api/coding/file?featureId=${f.id}&rel=${encodeURIComponent(rel)}&v=${encodeURIComponent(sketch?.at ?? '')}`
  // A sketch being drawn: the page follows it.
  usePoll(Boolean(sketching || sent || placing?.state === 'queued' || placing?.state === 'running'), 5000)
  const chosen = sketch?.options.find((o) => o.option === sketch.chosen)
  const pending = sketching || sent
  /** Sends an ask to the sketch agent; the page shows it as being worked on at once. */
  const after = (r: { ok: boolean; message: string; queued?: boolean }) => {
    setMsg(r.ok ? '' : r.message)
    if (r.ok) setSent(r.queued ? 'queued' : 'running')
    router.refresh()
    return r.ok
  }
  const ask = async (text: string) => after(await sketchAction(f.id, app.repoId, sc.name, text))
  const drawStates = async (extra = '') => after(await sketchStatesAction(f.id, app.repoId, sc.name, sc.states, extra))
  // Choosing also sends the agent on to draw the screen's states after it.
  const choose = (option: string) => start(async () => void after(await chooseSketchAction(f.id, app.repoId, sc.name, option, sc.states)))
  const states = sketch?.states && sketch.states.option === sketch.chosen ? sketch.states : undefined
  const [more, setMore] = useState(false)
  // What the detail view shows: an option ("o:A") or a state frame ("s:<state>").
  const items: DetailItem[] = sketch
    ? open.startsWith('s:')
      ? (states?.frames ?? []).map((x) => ({ key: `s:${x.state}`, nav: x.state, heading: `Trạng thái · ${x.state}`, file: x.file, detail: x.detail }))
      : sketch.options.map((o) => ({ key: `o:${o.option}`, nav: o.option, heading: `Phác thảo ${o.option}`, title: o.title, file: o.file, detail: o.detail, chosen: sketch.chosen === o.option }))
    : []
  // What every thread shows under an agent reply: a doc change it calls for, and the points it asks to confirm.
  const talk: TalkCtx | null = task ? { featureId: f.id, taskId: task.id, slug, docCrs: task.docCrs, busy: busy || Boolean(pending) } : null
  const threadOf = (key: string) => (sketch?.thread ?? []).filter((t) => (key.startsWith('s:') ? t.states && t.frame === key.slice(2) : !t.states && (t.option === key.slice(2) || !t.option)))
  const noDetail = sketch ? sketch.options.some((o) => !o.detail) : false
  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-4 px-4 py-6">
      {redo && (
        <div className="flex flex-col gap-1.5 rounded-[10px] border border-warn/50 bg-warn-soft px-4 py-3 text-[13px]">
          <b className="text-warn">{redo.state === 'review' ? 'Mockup làm lại của màn này đã xong — chờ bạn chốt' : 'Đã tạo task mockup làm lại cho màn này nhưng chưa chạy agent'}</b>
          {verdict?.verdict === 'redo' && (
            <div className="text-ink-2">
              Agent kiểm thấy màn này phải khác vì: {verdict.why}
              {verdict.changes.length > 0 && (
                <ul className="list-disc pl-5">
                  {verdict.changes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {redo.state === 'review' ? (
            <ol className="flex list-decimal flex-col gap-0.5 pl-5 text-ink">
              <li>Mở task mockup mới (nút dưới), đọc báo cáo của agent.</li>
              <li>
                Agent đưa phương án mới → chốt ở mục <b>«Mockup từng màn»</b> của task (agent chụp bộ ảnh cuối, ảnh thay vào tài liệu). Agent giữ ảnh cũ (chỉ cập nhật code) → bấm <b>«Chốt mockup làm lại»</b> ở đầu task.
              </li>
              <li>Cần sửa → góp ý trong chat của task, agent sửa và chụp lại.</li>
              <li>Chốt là xong mockup — cảnh báo ở bước «Mô tả chức năng» tắt. Commit / push / merge nhánh mockup là việc riêng, làm lúc nào cũng được (hoặc dừng task nếu không merge).</li>
            </ol>
          ) : (
            <span className="text-ink-2">Mở task và chạy agent, hoặc dừng task nếu không cần mockup lại nữa.</span>
          )}
          <div>
            <Link href={`/m/coding/t/${redo.taskId}`} className={BTN_PRI + ' !py-1 text-[12px]'}>
              Mở task mockup mới (task {redo.taskId}) →
            </Link>
          </div>
        </div>
      )}
      {!changed && !redo && verdict?.verdict === 'same' && (
        <div className="flex flex-col gap-1.5 rounded-[10px] border border-good/40 bg-good-soft px-4 py-3 text-[13px]">
          <b className="text-good">✓ Mô tả chức năng đã đổi, agent kiểm: mockup màn này vẫn đúng — không cần làm lại</b>
          <span className="text-ink-2">{verdict.why}</span>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy} onClick={() => start(async () => void (await seenMockupCheckAction(verdict.taskId), router.refresh()))}>
              Đã xem
            </button>
            <button
              type="button"
              className={BTN + ' !py-1 text-[12px]'}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const r = await mockupScreenAction(f.id, app.repoId, `${brief}\nMô tả chức năng của màn này đã đổi; agent kiểm kết luận mockup vẫn đúng («${verdict.why}») nhưng người dùng không đồng ý: làm lại mockup đúng mô tả HIỆN TẠI, chụp lại các ảnh bị ảnh hưởng.`)
                  if (!r.taskId) return setMsg(r.message)
                  await seenMockupCheckAction(verdict.taskId)
                  router.push(taskHref(r.taskId, r.needsStart ? 'start=1' : ''))
                })
              }
            >
              Không đồng ý — mockup lại màn này
            </button>
          </div>
        </div>
      )}
      {changed && (
        <div className="flex flex-col gap-2.5 rounded-[10px] border border-warn/50 bg-warn-soft px-4 py-3 text-[13px]">
          <b className="text-warn">⚠ Mô tả chức năng đổi sau khi mockup màn này đã merge — mockup có thể không còn đúng</b>
          {descChange && (
            <div className="flex flex-col gap-1.5">
              <span className="font-semibold">Mô tả đã sửa gì (chỗ liên quan tới màn này):</span>
              {descChange.sections.length > 0 && (
                <span className="text-[12.5px] text-ink-2">
                  Phần đổi trong tài liệu: {descChange.sections.join(' · ')}
                </span>
              )}
              {descChange.diff ? (
                <div className="max-h-[360px] overflow-auto rounded-md border border-line bg-surface font-mono text-[11.5px] leading-[1.55]">
                  {descChange.diff.split('\n').map((l, i) => (
                    <div key={i} className={'whitespace-pre-wrap px-2 ' + (l.startsWith('+') ? 'bg-good-soft/60 text-ink' : l.startsWith('-') ? 'bg-crit-soft/60 text-ink-2 line-through decoration-crit/40' : l === '…' ? 'text-center text-ink-3' : 'text-ink-3')}>
                      {l.startsWith('+') || l.startsWith('-') ? <span className={'mr-1 select-none font-semibold ' + (l.startsWith('+') ? 'text-good' : 'text-crit')}>{l.startsWith('+') ? '+' : '−'}</span> : null}
                      {l.replace(/^[+\- ] ?/, '')}
                    </div>
                  ))}
                </div>
              ) : (
                <span className="text-[12.5px] text-ink-3">Không lấy được chỗ đổi (bản cũ của tài liệu không còn) — mở tài liệu để xem.</span>
              )}
              <span className="text-[12px] text-ink-3">Dòng xanh (+) là nội dung mới, dòng đỏ gạch (−) là nội dung cũ đã bỏ.</span>
            </div>
          )}
          {check && check.state !== 'failed' ? (
            <div className="flex flex-col gap-1 rounded-md border border-line bg-surface/60 px-3 py-2">
              <span>
                <b>⏳ Agent {check.state === 'running' ? 'đang kiểm' : 'sắp kiểm (trong vòng 1 phút)'}</b> mockup màn này còn đúng mô tả mới không. Bạn không cần bấm gì:
              </span>
              <ul className="list-disc pl-5 text-ink-2">
                <li>Vẫn đúng → cảnh báo tự tắt, ở đây ghi lại lý do để bạn xem lại.</li>
                <li>Phải khác → app tự mở task mockup cho các màn đó và chạy agent code lại, chụp ảnh. Bạn chỉ xem ảnh mới và chốt.</li>
              </ul>
            </div>
          ) : check?.state === 'failed' ? (
            <div className="flex flex-col gap-1.5 rounded-md border border-crit/30 bg-surface/60 px-3 py-2">
              <span>
                <b className="text-crit">Agent chưa kiểm được</b>
                {check.error ? `: ${check.error}` : '.'}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={busy} onClick={() => start(async () => void (await recheckMockupAction(check.taskId), router.refresh()))}>
                  Cho agent kiểm lại
                </button>
                <button
                  type="button"
                  className={BTN + ' !py-1 text-[12px]'}
                  disabled={busy}
                  onClick={() =>
                    start(async () => {
                      await acknowledgeChainAction(check.taskId)
                      router.refresh()
                    })
                  }
                >
                  Bỏ qua — mockup vẫn đúng
                </button>
              </div>
            </div>
          ) : (
            <>
          <div className="flex flex-col gap-1">
            <span className="font-semibold">Bạn cần làm:</span>
            <ol className="flex list-decimal flex-col gap-1 pl-5 text-ink">
              <li>So chỗ đổi ở trên với ảnh mockup hiện có của màn (kéo xuống phần ảnh). Câu hỏi cần trả lời: màn có phải <b>hiện khác đi</b> không — thêm / bớt / đổi chỗ phần tử, đổi chữ trên màn, thêm trạng thái (rỗng, lỗi, mờ / ẩn…).</li>
              <li>
                <b>Có, UI phải khác:</b> tới <b>«2. Code mockup thật»</b>, ghi chú thêm nếu muốn, bấm <b>«Code mockup…»</b> — app gửi kèm chỗ đổi này cho agent để code lại đúng mô tả mới và chụp ảnh. Muốn chọn bố cục khác trước thì dùng «1. Phác thảo bố cục» (rẻ, nhanh) rồi mới code.
              </li>
              <li>Mở task mockup, xem ảnh và chốt — ảnh chốt tự thay vào mô tả chức năng; cảnh báo trên trang việc chuyển thành «đang mockup lại», chốt xong thì tắt.</li>
              <li>
                <b>Không, chỉ đổi logic / dữ liệu:</b> bấm <b>«Mockup vẫn đúng»</b> bên dưới.
                {descChange && descChange.screens.length > 1 ? ` Lưu ý: nút này tắt cảnh báo cho cả mockup ${app.name} (${descChange.screens.length} màn trong chỗ đổi: ${descChange.screens.join(' · ')}) — xem hết các màn đó trước.` : ''}
              </li>
            </ol>
            {descChange?.coder && <span className="text-[12px] text-ink-3">Task code {descChange.coder} vẫn code theo mô tả mới; mockup là hình để bạn / PO đối chiếu và để dán vào tài liệu.</span>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a href="#code-mockup" className={BTN_PRI + ' !py-1 text-[12px]'}>
              Tới «2. Code mockup thật» ↓
            </a>
            {descChange ? (
              <button
                type="button"
                className={BTN + ' !py-1 text-[12px]'}
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    await acknowledgeChainAction(descChange.taskId)
                    router.push(`/m/coding/${f.id}?step=spec`)
                  })
                }
              >
                Mockup vẫn đúng — không cần làm lại
              </button>
            ) : (
              <Link href={`/m/coding/${f.id}?step=spec`} className={BTN + ' !py-1 text-[12px]'}>
                Thôi — không cần mockup lại
              </Link>
            )}
          </div>
            </>
          )}
        </div>
      )}
      <header className="flex flex-col gap-2 border-b border-line pb-4">
        <Link href={`/m/coding/${f.id}?step=spec`} className={BACK_BTN}>
          ← {f.jiraKey} · Mô tả chức năng
        </Link>
        <h1 className="flex flex-wrap items-center gap-2 text-[22px] font-semibold tracking-tight">
          <span className={'rounded px-1.5 py-[1px] text-[12px] font-semibold ' + (sc.change === 'new' ? 'bg-accent-soft text-accent-ink' : 'bg-warn-soft text-warn')}>{sc.change === 'new' ? 'Mới' : 'Sửa'}</span>
          {sc.name}
          {redo || (changed && status === 'done') ? (
            <span className="rounded bg-warn-soft px-1.5 py-[1px] text-[12px] font-semibold text-warn" title="Ảnh trong tài liệu là của mockup trước — mô tả đã đổi sau đó">
              {redo?.state === 'review' ? 'ảnh trong tài liệu là bản cũ — mockup mới chờ chốt' : 'ảnh trong tài liệu là bản cũ — cần xem lại'}
            </span>
          ) : (
            <span className={'rounded px-1.5 py-[1px] text-[12px] font-semibold ' + STATUS[status].cls}>{STATUS[status].text}</span>
          )}
        </h1>
        <span className="text-[13px] text-ink-3">{app.name}</span>
      </header>
      <HeldChanges featureId={f.id} compact />
      {status === 'unplaced' && (
        <section className="flex flex-wrap items-center gap-2 rounded-lg border border-warn/60 bg-warn-soft px-4 py-2.5 text-[12.5px]">
          <span className="min-w-0 flex-1">
            Màn này đã có <b>{unplaced.length} ảnh mockup</b> đã chốt nhưng mô tả chức năng {app.name} chưa chèn — vì vậy vẫn tính là thiếu.
            {placing && (
              <span className="mt-1 flex items-center gap-1.5 font-medium">
                {(placing.state === 'running' || placing.state === 'queued') && <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-accent" />}
                {placing.state === 'running'
                  ? 'Agent mô tả chức năng đang chèn ảnh — xong trang này tự cập nhật.'
                  : placing.state === 'queued'
                    ? 'Đã gửi — agent mô tả chức năng đang bận, xong lượt hiện tại sẽ chèn ảnh.'
                    : placing.state === 'done'
                      ? 'Agent đã trả lời nhưng tài liệu vẫn chưa có ảnh của màn này — mở task để xem (có thể bản sửa đang chờ bạn duyệt).'
                      : 'Lượt chèn ảnh bị lỗi — mở task để gửi lại.'}
                <Link href={taskHref(placing.taskId)} className="text-accent-ink underline">
                  Mở task mô tả chức năng →
                </Link>
              </span>
            )}
          </span>
          {!(placing?.state === 'running' || placing?.state === 'queued') && (
            <>
              <button type="button" className={BTN_PRI} disabled={busy} onClick={() => start(async () => { const r = await placeMockupsAction(f.id, app.repoId, sc.name); if (!r.ok) setMsg(r.message); router.refresh() })}>
                {busy ? 'Đang gửi…' : placing ? 'Nhờ chèn lại' : 'Nhờ agent chèn vào tài liệu'}
              </button>
              <Help text="Chèn các ảnh mockup đã chốt của màn này vào file mô tả chức năng của app (thay wireframe / ảnh cũ của màn). App tự chèn được thì không tốn lượt agent; không tìm được chỗ hoặc agent mô tả chức năng đang bận thì nhờ agent đó chèn." />
            </>
          )}
          {msg && <span className="w-full text-crit">{msg}</span>}
        </section>
      )}
      {codeAsk && <CodeAsk ask={codeAsk} shots={images.filter((n) => n.includes('--'))} img={img} opts={shotOpts} />}
      {(() => {
        const last = sketch?.thread?.at(-1)
        if (!sketch || !last?.questions?.length || sent || sketching || sketchAskDone) return null
        const key = last.states ? (last.frame ? `s:${last.frame}` : '') : last.option ? `o:${last.option}` : ''
        return (
          <section className="flex flex-col gap-2 rounded-lg border-2 border-warn bg-warn-soft px-4 py-3">
            <h2 className="text-[14px] font-semibold text-warn">
              ❓ Agent phác thảo đang hỏi bạn {last.questions.length} điểm{last.option ? ` (phương án ${last.option}${last.frame ? ` · khung «${last.frame}»` : ''})` : ''}
            </h2>
            <ul className="list-disc pl-5 text-[12.5px]">
              {last.questions.map((q) => (
                <li key={q}>{q}</li>
              ))}
            </ul>
            <button type="button" className={BTN_PRI + ' self-start'} onClick={() => (key ? setOpen(key) : document.getElementById(last.states ? 'trang-thai' : 'trao-doi-chung')?.scrollIntoView({ behavior: 'smooth', block: 'center' }))}>
              Trả lời từng điểm
            </button>
          </section>
        )
      })()}

      {(() => {
        // The sketch settled, nothing asked any more: say so, and what comes next.
        const last = sketch?.thread?.at(-1)
        if (!sketch || !chosen || pending || last?.questions?.length || (images.length && !imagesBehind)) return null
        const needStates = sc.states.length > 0 && !states?.frames.length
        if (codedSince)
          return (
            <section className="flex flex-wrap items-center gap-2 rounded-lg border border-accent/50 bg-accent-soft px-4 py-2.5 text-[12.5px]">
              <span className="min-w-0 flex-1">✓ Phác thảo {chosen.option} đã chốt và đã gửi agent code mockup — chờ agent code xong, xem và chốt ảnh trên trang task.</span>
              {task && (
                <Link href={taskHref(task.id)} className={BTN + ' !py-1 text-[12px]'}>
                  Mở task mockup →
                </Link>
              )}
            </section>
          )
        return (
          <section className="flex flex-wrap items-center gap-2 rounded-lg border-2 border-good bg-good-soft px-4 py-2.5 text-[12.5px]">
            <span className="min-w-0 flex-1">
              <b className="text-good">✓ Phác thảo đã xong:</b> đã chốt phương án {chosen.option}
              {states?.frames.length ? `, đã vẽ ${states.frames.length} trạng thái` : ''}, agent không còn câu hỏi nào.{' '}
              {imagesBehind
                ? `Phác thảo đổi lúc ${fmtAt(imagesBehind)}, sau khi chụp ảnh của màn — ảnh chưa theo phác thảo mới cho tới khi code mockup lại.`
                : needStates
                  ? 'Có thể cho vẽ các trạng thái trước, hoặc code mockup luôn.'
                  : 'Bước tiếp theo: code mockup thật.'}
            </span>
            <button type="button" className={BTN_PRI} onClick={() => document.getElementById('code-mockup')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
              Tới «Code mockup theo phác thảo {chosen.option}» ↓
            </button>
          </section>
        )
      })()}

      <section className={CARD + ' flex flex-col gap-1.5 text-[13px]'}>
        <h2 className="text-[14px] font-semibold">Màn này</h2>
        <p className="text-ink">{sc.what}</p>
        {sc.states.length > 0 && (
          <div>
            <span className="text-ink-3">Trạng thái cần hình:</span>
            <ul className="ml-5 list-disc text-ink-2">
              {sc.states.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
        )}
        {sc.reach && (
          <p>
            <span className="text-ink-3">Vào màn:</span> <span className="text-ink-2">{sc.reach}</span>
          </p>
        )}
      </section>

      {rules && rules.pending.length > 0 && (
        <section className={CARD + ' flex flex-col gap-2 border-warn/60'}>
          <h2 className="text-[14px] font-semibold">⚠ Có quy ước chung mới sau khi màn này đã chốt</h2>
          <ul className="list-disc pl-5 text-[12.5px]">
            {rules.pending.map((r) => (
              <li key={r.id}>
                {r.rule} <span className="text-ink-3">— chốt ở màn «{r.from}»</span>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={BTN_PRI}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const r = await rulesReviewAction(rules.taskId, sc.name, rules.slugs, true)
                  setMsg(r.message)
                  router.refresh()
                })
              }
            >
              Nhờ agent kiểm tra màn này
            </button>
            <Help align="left" text="Gửi agent mockup (một lượt agent, tốn token) đối chiếu màn này với các quy ước chung mới. Màn đã chốt phác thảo: agent chỉ liệt kê chỗ lệch và đề xuất, không vẽ lại; màn đã code mockup: agent sửa code UI và ảnh nếu lệch." />
            <button
              type="button"
              className={BTN}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  await rulesReviewAction(rules.taskId, sc.name, rules.slugs, false)
                  router.refresh()
                })
              }
            >
              Màn này vẫn đúng — bỏ qua
            </button>
            <Help align="left" text="Chỉ xoá cảnh báo quy ước mới cho màn này — không gửi agent, không đổi phác thảo hay ảnh. Dùng khi bạn đã tự xem và thấy màn vẫn theo đúng quy ước." />
          </div>
        </section>
      )}
      {rules && rules.all.length > 0 && <SharedRules taskId={rules.taskId} app={app.name} rules={rules.all} />}
      {loose.length > 0 && (
        <section className={CARD + ' flex flex-col gap-2 border-warn/50'}>
          <h2 className="text-[14px] font-semibold">Agent đã vẽ màn chưa gắn tên · {loose.length}</h2>
          <p className="text-[12.5px] text-ink-3">Lúc làm mockup màn khác, agent vẽ thêm các màn này dưới tên riêng. Nếu một trong số đó chính là «{sc.name}», bấm «Là màn này» — ảnh được gắn vào màn này và màn hết báo thiếu.</p>
          <div className="flex flex-wrap gap-2">
            {loose.map((l) => (
              <div key={l.slug} className="flex w-[260px] gap-2 rounded-md border border-line p-2">
                {l.image && <ZoomImg src={img(l.image)} alt={l.screen} className="h-[120px] w-[56px] shrink-0 rounded bg-white object-contain" />}
                <div className="flex min-w-0 flex-col gap-1 text-[12px]">
                  <b className="line-clamp-2">{l.screen}</b>
                  <span className="line-clamp-3 text-ink-2">{l.title}</span>
                  <span className="mt-auto inline-flex items-center gap-1.5 self-start">
                    <button
                      type="button"
                      className={BTN_PRI + ' mt-auto self-start !py-1 text-[12px]'}
                      disabled={busy}
                      onClick={() =>
                        start(async () => {
                          const r = await tieMockupScreenAction(l.taskId, l.slug, sc.name)
                          if (!r.ok) setMsg(r.message)
                          router.refresh()
                        })
                      }
                    >
                      Là màn này
                    </button>
                    <Help align="left" text={`Gắn bộ ảnh agent vẽ dưới tên khác này vào màn «${sc.name}» (ghi trong task mockup), rồi cập nhật lại tiến độ việc — màn hết báo thiếu mockup. Không gọi agent.`} />
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {images.length > 0 && (
        <section className={CARD + ' flex flex-col gap-2'}>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[14px] font-semibold">Ảnh của màn · {images.length}</h2>
            {imagesBehind && (
              <>
                <span className="rounded-full bg-warn-soft px-2 py-0.5 text-[11.5px] font-medium text-warn" title="Ảnh là ảnh chụp mockup đã code — phác thảo đổi sau đó thì ảnh không tự vẽ lại">
                  Cũ hơn phác thảo (đổi lúc {fmtAt(imagesBehind)}){codedSince ? ' · đang chờ agent code lại' : ''}
                </span>
                {!codedSince && (
                  <button type="button" className={BTN + ' !py-0.5 text-[12px]'} onClick={() => document.getElementById('code-mockup')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
                    Code mockup lại ↓
                  </button>
                )}
              </>
            )}
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2">
            {images.map((n) => (
              <figure key={n} className="flex flex-col gap-1 rounded-md border border-line p-1.5">
                <ZoomImg src={img(n)} alt={`${shotLabel(n, shotOpts).title} — ${n}`} className="h-[280px] w-full rounded bg-white object-contain" />
                <figcaption className="flex flex-col text-[12px]">
                  {(() => {
                    const l = shotLabel(n, shotOpts)
                    return (
                      <>
                        <span className="line-clamp-2 font-medium" title={n}>
                          {l.option ? `${l.option} · ` : ''}
                          {l.title}
                        </span>
                        {l.tail && <span className="truncate font-mono text-[10.5px] text-ink-3">{l.tail}</span>}
                      </>
                    )
                  })()}
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      <section className={CARD + ' flex flex-col gap-2'}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[14px] font-semibold">1. Phác thảo bố cục</h2>
          {sketch && (
            <span className="text-[12px] text-ink-3">
              vòng {sketch.round}
              {chosen ? ` · đã chốt ${chosen.option}` : ''}
            </span>
          )}
          {sketching && (
            <span className="flex items-center gap-1.5 text-[12px] text-accent-ink">
              <span aria-hidden className="size-2 animate-pulse rounded-full bg-accent" />
              {sketching === 'queued' ? 'đang xếp hàng chờ agent' : 'agent đang trả lời / phác thảo…'}
            </span>
          )}
        </div>
        {peers.length > 0 && <PeerSketches featureId={f.id} app={app.name} peers={peers} />}
        <p className="text-[12.5px] text-ink-3">Agent vẽ nhanh 2–3 wireframe (chưa code, rẻ và nhanh) để bạn xem, trao đổi, góp ý chỉnh, rồi chốt một bố cục. Chốt xong agent vẽ tiếp từng trạng thái của màn theo bố cục đó; rồi mới code mockup thật.</p>
        {sketch && sketch.options.length > 0 && (
          <>
            {sketch.reply && <div className="max-h-[132px] overflow-auto rounded-md bg-surface-2 px-3 py-2 text-[12.5px]"><Markdown text={sketch.reply} doc /></div>}
            {noDetail && !pending && (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-line px-3 py-1.5 text-[12.5px]">
                <span className="min-w-0 flex-1 text-ink-2">Khó đọc wireframe? Nhờ agent mô tả rõ từng phương án (từng vùng, thao tác, ưu / nhược) — không vẽ lại.</span>
                <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy} onClick={() => start(async () => void (await ask('Hỏi: Mô tả chi tiết từng phương án: từng vùng từ trên xuống, bấm / vuốt gì thì sao, trạng thái, ưu / nhược so với phương án khác.')))}>
                  Nhờ agent mô tả
                </button>
                <Help text="Gửi agent phác thảo một lượt hỏi (tốn token): mô tả chi tiết từng phương án — từng vùng, thao tác, trạng thái, ưu / nhược. Không vẽ lại wireframe." />
              </div>
            )}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
              {sketch.options.map((o) => {
                const talk = (sketch.thread ?? []).filter((t) => t.option === o.option).length
                return (
                  <figure key={o.option} className={'flex flex-col gap-1.5 rounded-md border p-2 ' + (sketch.chosen === o.option ? 'border-good ring-1 ring-good' : 'border-line')}>
                    <button type="button" className="group relative cursor-zoom-in" onClick={() => setOpen(`o:${o.option}`)} aria-label={`Xem chi tiết phác thảo ${o.option}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={file(o.file)} alt={`Phác thảo ${o.option}`} className="h-[420px] w-full rounded bg-white object-contain" />
                      <span className="absolute right-1.5 top-1.5 rounded bg-black/60 px-1.5 py-[1px] text-[11px] text-white opacity-0 group-hover:opacity-100">Xem lớn</span>
                    </button>
                    <figcaption className="line-clamp-3 flex-1 text-[12.5px]" title={o.title}>
                      <b>{o.option}</b> — {o.title}
                    </figcaption>
                    <div className="mt-auto flex gap-1.5">
                      <button type="button" className={BTN + ' flex-1 !py-1 text-[12px]'} onClick={() => setOpen(`o:${o.option}`)}>
                        Chi tiết / hỏi{talk ? ` · ${talk}` : ''}
                      </button>
                      {sketch.chosen === o.option ? (
                        <span className="flex flex-1 items-center justify-center text-[12px] font-semibold text-good">✓ Đã chốt</span>
                      ) : (
                        <>
                          <button type="button" className={BTN + ' flex-1 !py-1 text-[12px]'} disabled={busy || Boolean(pending)} onClick={() => choose(o.option)}>
                            Chốt {o.option}
                          </button>
                          <Help text={`Chốt phương án ${o.option} làm bố cục của màn: lưu vào task mockup và ghi một file quyết định vào thư mục chung. Nếu phương án này chưa có khung trạng thái, agent phác thảo vẽ tiếp các trạng thái (một lượt agent).`} />
                        </>
                      )}
                    </div>
                  </figure>
                )
              })}
            </div>
          </>
        )}
        {chosen && (
          <div className="flex flex-col gap-2 border-t border-line pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[13.5px] font-semibold">Các trạng thái của phương án {chosen.option}</h3>
              {states && <span className="text-[12px] text-ink-3">{states.frames.length} khung</span>}
              {!pending && states && !states.stale && (
                <button type="button" className={BTN + ' ml-auto !py-1 text-[12px]'} onClick={() => setMore((x) => !x)}>
                  {more ? 'Đóng' : 'Thêm / vẽ lại trạng thái…'}
                </button>
              )}
            </div>
            {states?.stale && !pending && (
              <div className="flex flex-wrap items-center gap-2 rounded-md bg-warn-soft px-3 py-1.5 text-[12.5px] text-warn">
                <span className="min-w-0 flex-1">⚠ Phương án {chosen.option} vừa được vẽ lại — các khung trạng thái dưới đây còn theo bản cũ.</span>
                <button type="button" className={BTN + ' !py-1 text-[12px]'} disabled={busy} onClick={() => start(async () => void (await drawStates('Phương án đã chốt vừa được vẽ lại: vẽ lại mọi khung trạng thái theo bản mới.')))}>
                  Vẽ lại trạng thái
                </button>
                <Help text={`Gửi agent phác thảo một lượt (tốn token) vẽ lại mọi khung trạng thái theo bản mới của phương án ${chosen.option}. Khung cũ được thay khi agent xong.`} />
              </div>
            )}
            {!states && !pending && (
              <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                <span className="min-w-0 flex-1 text-ink-3">Chưa vẽ các trạng thái (trống, đang chọn, lỗi…) theo phương án đã chốt.</span>
                <button type="button" className={BTN_PRI + ' !py-1 text-[12px]'} disabled={busy} onClick={() => start(async () => void (await drawStates()))}>
                  Vẽ các trạng thái
                </button>
                <Help text={`Gửi agent phác thảo một lượt (tốn token) vẽ wireframe từng trạng thái của màn (trống, đang tải, lỗi…) theo phương án ${chosen.option} đã chốt. Chưa code gì.`} />
              </div>
            )}
            {states?.reply && <div className="max-h-[96px] overflow-auto rounded-md bg-surface-2 px-3 py-2 text-[12.5px]"><Markdown text={states.reply} doc /></div>}
            {states && states.frames.length > 0 && (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
                {states.frames.map((x) => {
                  const talk = threadOf(`s:${x.state}`).length
                  return (
                    <figure key={x.state} className="flex flex-col gap-1.5 rounded-md border border-line p-2">
                      <button type="button" className="cursor-zoom-in" onClick={() => setOpen(`s:${x.state}`)} aria-label={`Xem trạng thái ${x.state}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={file(x.file)} alt={x.state} className="h-[340px] w-full rounded bg-white object-contain" />
                      </button>
                      <figcaption className="line-clamp-2 flex-1 text-[12.5px] font-medium" title={x.state}>
                        {x.state}
                      </figcaption>
                      <button type="button" className={BTN + ' mt-auto !py-1 text-[12px]'} onClick={() => setOpen(`s:${x.state}`)}>
                        Chi tiết / hỏi{talk ? ` · ${talk}` : ''}
                      </button>
                    </figure>
                  )
                })}
              </div>
            )}
            {states && <div id="trang-thai" />}
            {states && <SketchThread items={(sketch?.thread ?? []).filter((t) => t.states && !t.frame)} talk={talk} onAnswer={sketchAskDone ? undefined : (kind, text) => drawStates(kind === 'ask' ? `Hỏi: ${text}` : `Góp ý: ${text}`)} />}
            {more && !pending && (
              <MockupAsk
                featureId={f.id}
                screen={sc.name}
                busy={busy}
                title="Thêm trạng thái / vẽ lại các khung"
                label="Gửi — vẽ"
                placeholder="Vd: thêm trạng thái khi chưa có phòng nào; vẽ lại khung «Đang chọn» cho sheet cao hơn… Dán / kéo ảnh tham khảo vào đây."
                onSend={async (extra) => {
                  const ok = await drawStates(`Góp ý:${extra || ' vẽ thêm trạng thái còn thiếu.'}`)
                  if (ok) setMore(false)
                  return ok
                }}
              />
            )}
          </div>
        )}
        {sent && !sketching && (
          <span className="flex items-center gap-1.5 text-[12.5px] text-accent-ink">
            <span aria-hidden className="size-2 animate-pulse rounded-full bg-accent" />
            {sent === 'queued' ? 'Đã gửi — đang xếp hàng chờ agent, tự chạy khi rảnh.' : 'Đã gửi — agent đang trả lời / phác thảo…'}
          </span>
        )}
        {sketch && <div id="trao-doi-chung" />}
        {sketch && <SketchThread items={(sketch.thread ?? []).filter((t) => !t.option)} talk={talk} onAnswer={sketchAskDone ? undefined : (kind, text) => ask(kind === 'ask' ? `Hỏi: ${text}` : `Góp ý của người dùng: ${text}`)} />}
        {!sketching && !sent && (
          <MockupAsk
            featureId={f.id}
            screen={sc.name}
            busy={busy}
            title={sketch ? 'Trao đổi / góp ý với agent phác thảo' : 'Ghi chú cho agent phác thảo (không bắt buộc — để trống thì agent tự dựa vào màn có sẵn trong code của app này)'}
            label={sketch ? 'Góp ý — vẽ lại' : 'Cho agent phác thảo'}
            placeholder={sketch ? 'Vd: chưa giống ảnh đính kèm ở phần tiêu đề — bạn thấy khác ở đâu? / B nhưng đưa nút Xong lên thanh tiêu đề… «Trao đổi» để hỏi và thống nhất trước (không vẽ lại); «Góp ý — vẽ lại» khi đã rõ. Dán / kéo ảnh tham khảo vào đây.' : undefined}
            alt={sketch ? { label: 'Trao đổi (không vẽ lại)', onSend: (extra) => ask(`Hỏi:${extra || ' Các phác thảo khác ảnh đính kèm ở đâu?'}`) } : undefined}
            onSend={(extra) => ask(sketch ? `Góp ý của người dùng:${extra || ' (không ghi gì — vẽ lại cho gọn hơn)'}` : `${brief}${extra}`)}
          />
        )}
        {sketch && task && <DocChange featureId={f.id} taskId={task.id} source={`sketch:${slug}:new`} />}
      </section>

      {sketch && items.some((x) => x.key === open) && (
        <SketchDetail
          items={items}
          current={open}
          thread={threadOf(open)}
          talk={talk}
          src={file}
          pending={pending}
          busy={busy}
          featureId={f.id}
          screen={sc.name}
          onOpen={setOpen}
          onChoose={(it) => choose(it.nav)}
          onAsk={(it, kind, extra) =>
            it.key.startsWith('s:')
              ? ask(`Trạng thái của: ${chosen?.option ?? ''}\nKhung: ${it.nav}\n${kind === 'ask' ? `Hỏi:${extra || ' Mô tả chi tiết khung này.'}` : `Góp ý:${extra || ' vẽ lại cho gọn, rõ hơn.'}`}`)
              : ask(`Phương án: ${it.nav}\n${kind === 'ask' ? `Hỏi:${extra || ' Mô tả chi tiết phương án này.'}` : `Góp ý:${extra || ' vẽ lại cho gọn, rõ hơn.'}`}`)
          }
        />
      )}

      <section className={CARD + ' flex flex-col gap-2'}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[14px] font-semibold">2. Code mockup thật</h2>
          {task && (
            <Link href={taskHref(task.id)} className={BTN + ' ml-auto !py-1 text-[12px]'}>
              Mở task mockup ({TASK_STATE_LABEL[task.state as keyof typeof TASK_STATE_LABEL] ?? task.state}) →
            </Link>
          )}
        </div>
        <p className="text-[12.5px] text-ink-3">
          {chosen ? `Code UI thật theo phác thảo ${chosen.option} đã chốt, trên nhánh mockup, tự chụp bằng test — bạn xem và chốt trên trang task.` : 'Nên chốt một phác thảo ở bước 1 trước. Không có phác thảo thì agent tự đề xuất 2–3 cách bố trí, code thật rồi chụp.'}
        </p>
        <div id="code-mockup" className="scroll-mt-6" />
        {(() => {
          // Coded after the sketch's last change: shots newer than it (done), or sent and not shot yet (being coded).
          const shotAt = Math.max(0, ...Object.values(versions))
          const done = Boolean(chosen && images.length && !imagesBehind)
          const coding = Boolean(chosen && codedSince && imagesBehind)
          // Sent here to redo it (the description changed after the mockup was merged): the form, not «done».
          if (changed || !(done || coding)) return null
          return (
            <div className={'flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-[12.5px] ' + (done ? 'border border-good/40 bg-good-soft' : 'border border-accent/40 bg-accent-soft')}>
              <span className="min-w-0 flex-1">
                {done ? (
                  <>
                    <b className="text-good">✓ Đã code mockup theo phác thảo {chosen!.option}</b> — ảnh chụp lúc {fmtAt(new Date(shotAt).toISOString())}, mới hơn phác thảo. Cần sửa thì góp ý trong chat trên trang task — agent sửa và chụp lại.
                  </>
                ) : (
                  <>Đã gửi agent code mockup theo phác thảo {chosen!.option} — chờ agent code và chụp xong.</>
                )}
              </span>
            </div>
          )
        })()}
        {/* Coded (or being coded) after the sketch's last change: changes go by the task's chat; the form comes back when the sketch changes. */}
        {(changed || !(chosen && ((images.length && !imagesBehind) || (codedSince && imagesBehind)))) && (
          <MockupAsk
          featureId={f.id}
          screen={sc.name}
          // While the sketches / states are being drawn: code after them, with every state frame in the brief.
          busy={busy || Boolean(pending)}
          title={pending ? 'Đợi agent vẽ xong phác thảo / các trạng thái rồi code mockup (để agent nhận đủ các khung)' : 'Ghi chú thêm cho agent mockup (không bắt buộc)'}
          label={pending ? 'Đang vẽ phác thảo…' : chosen ? `Code mockup theo phác thảo ${chosen.option}` : 'Code mockup (chưa chốt phác thảo)'}
          onSend={(extra) =>
            start(async () => {
              const follow = chosen
                ? `\nTheo phác thảo đã chốt (phương án ${chosen.option}: ${chosen.title}): \`${chosen.file}\` trong thư mục chung — code đúng bố cục này (một phương án, không cần đề xuất thêm), dùng component / style thật của app.${
                    states?.frames.length ? `\nCác trạng thái đã phác thảo theo phương án này (chụp đủ từng trạng thái, đúng như khung):\n${states.frames.map((x) => `- ${x.state}: \`${x.file}\``).join('\n')}` : ''
                  }`
                : ''
              const redo = changed
                ? `\nMô tả chức năng của màn này đã đổi sau lần mockup trước (thay đổi yêu cầu): làm lại mockup đúng mô tả HIỆN TẠI (đọc kỹ các quy tắc / trạng thái đã đổi), chụp lại các ảnh bị ảnh hưởng.${descChange?.diff ? `\nChỗ mô tả đã đổi liên quan tới màn này (+ mới, - cũ):\n\`\`\`diff\n${descChange.diff.slice(0, 6000)}\n\`\`\`` : ''}`
                : ''
              const r = await mockupScreenAction(f.id, app.repoId, `${brief}${follow}${redo}${extra}`)
              if (!r.taskId) return setMsg(r.message)
              router.push(taskHref(r.taskId, r.needsStart ? 'start=1' : ''))
            })
          }
          />
        )}
        <div className="flex items-center gap-2 border-t border-line pt-2 text-[12.5px]">
          <span className="min-w-0 flex-1 text-ink-3">Màn này không cần hình (chỉ đổi logic / một chữ trên màn đang có)?</span>
          <button
            type="button"
            className={BTN + ' !py-1 text-[12px]'}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await setNoMockupAction(f.id, app.name, sc.name, status !== 'skipped')
                if (!r.ok) setMsg(r.message)
                router.refresh()
              })
            }
          >
            {status === 'skipped' ? 'Cần mockup lại' : 'Không cần mockup'}
          </button>
          <Help text={status === 'skipped' ? 'Bỏ đánh dấu «không cần mockup» của màn này (lưu trong việc): màn lại được tính là cần ảnh mockup trong mô tả chức năng.' : 'Đánh dấu màn này không cần hình (lưu trong việc, ghi một file quyết định vào thư mục chung): màn không còn bị tính là thiếu mockup. Dùng khi chỉ đổi logic / một chữ trên màn đang có.'} />
        </div>
        {msg && <span className="text-[12px] text-crit">{msg}</span>}
      </section>
    </div>
  )
}

interface DetailItem {
  key: string
  /** What the ← → buttons show: the option letter or the state's name. */
  nav: string
  heading: string
  title?: string
  file: string
  detail?: string
  chosen?: boolean
}

/** One sketch option or state frame, large, with what the agent says about it and a place to ask or ask for a redraw of just it. */
function SketchDetail({
  items,
  current,
  thread,
  talk,
  src,
  pending,
  busy,
  featureId,
  screen,
  onOpen,
  onChoose,
  onAsk,
}: {
  items: DetailItem[]
  current: string
  thread: NonNullable<SketchState['thread']>
  talk: TalkCtx | null
  src: (rel: string) => string
  pending: false | '' | 'running' | 'queued'
  busy: boolean
  featureId: number
  screen: string
  onOpen: (key: string) => void
  onChoose: (item: DetailItem) => void
  onAsk: (item: DetailItem, kind: 'ask' | 'redraw', extra: string) => Promise<boolean>
}) {
  const i = items.findIndex((x) => x.key === current)
  const o = items[i]
  const prev = items[i - 1]
  const next = items[i + 1]
  const frame = o.key.startsWith('s:')
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpen('')
      if ((e.target as HTMLElement)?.tagName === 'TEXTAREA') return
      if (e.key === 'ArrowLeft' && prev) onOpen(prev.key)
      if (e.key === 'ArrowRight' && next) onOpen(next.key)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onOpen, prev, next])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => onOpen('')}>
      <div role="dialog" aria-modal="true" aria-label={o.heading} className="flex max-h-full w-full max-w-[1100px] flex-col overflow-hidden rounded-lg bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">
            {o.heading}
            {o.chosen && <span className="ml-2 text-[12px] font-semibold text-good">✓ Đã chốt</span>}
          </h2>
          <button type="button" className={BTN + ' max-w-[160px] truncate !py-1 text-[12px]'} disabled={!prev} onClick={() => prev && onOpen(prev.key)}>
            ← {prev?.nav ?? ''}
          </button>
          <button type="button" className={BTN + ' max-w-[160px] truncate !py-1 text-[12px]'} disabled={!next} onClick={() => next && onOpen(next.key)}>
            {next?.nav ?? ''} →
          </button>
          <button type="button" className={BTN + ' !py-1 text-[12px]'} onClick={() => onOpen('')} aria-label="Đóng">
            ✕
          </button>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-auto md:grid-cols-[minmax(300px,420px)_1fr] md:overflow-hidden">
          <div className="flex flex-col gap-1 border-line bg-surface-2 p-3 md:overflow-auto md:border-r">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src(o.file)} alt={o.heading} className="w-full rounded bg-white object-contain shadow-sm" />
            <a href={src(o.file)} target="_blank" rel="noreferrer" className="self-end text-[12px] text-accent-ink hover:underline">
              Mở ảnh riêng ↗
            </a>
          </div>
          <div className="flex min-h-0 flex-col gap-3 p-4 text-[13px] md:overflow-auto">
            {o.title && <p className="font-medium">{o.title}</p>}
            {o.detail ? <div className="rounded-md bg-surface-2 px-3 py-2 text-[12.5px] leading-relaxed"><Markdown text={o.detail} doc /></div> : <p className="text-[12.5px] text-ink-3">Chưa có mô tả chi tiết — hỏi bên dưới (vd «mô tả rõ từng vùng»), agent trả lời mà không vẽ lại.</p>}
            <SketchThread items={thread} showScope={!frame} talk={talk} onAnswer={(kind, text) => onAsk(o, kind, text)} />
            {pending ? (
              <span className="flex items-center gap-1.5 text-[12.5px] text-accent-ink">
                <span aria-hidden className="size-2 animate-pulse rounded-full bg-accent" />
                {pending === 'queued' ? 'Đã gửi — đang xếp hàng chờ agent, tự chạy khi rảnh.' : 'Đã gửi — agent đang trả lời / vẽ lại…'}
              </span>
            ) : (
              <div>
                <MockupAsk
                  featureId={featureId}
                  screen={screen}
                  busy={busy}
                  title={frame ? `Hỏi hoặc góp ý khung «${o.nav}»` : `Hỏi hoặc góp ý riêng phương án ${o.nav}`}
                  label="Hỏi agent"
                  placeholder={`Vd: vùng ② là gì, bấm vào thì sao? — hoặc góp ý rồi bấm «Vẽ lại».`}
                  onSend={(extra) => onAsk(o, 'ask', extra)}
                  alt={{ label: frame ? 'Góp ý — vẽ lại khung này' : `Góp ý — vẽ lại ${o.nav}`, onSend: (extra) => onAsk(o, 'redraw', extra) }}
                />
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 border-t border-line px-4 py-2.5">
          <span className="min-w-0 flex-1 text-[12px] text-ink-3">← → chuyển {frame ? 'khung' : 'phương án'} · Esc đóng</span>
          {!frame && !o.chosen && (
            <button
              type="button"
              className={BTN_PRI + ' !py-1 text-[12px]'}
              disabled={busy || Boolean(pending)}
              onClick={() => {
                onChoose(o)
                onOpen('')
              }}
            >
              Chốt phác thảo {o.nav}
            </button>
          )}
          {!frame && !o.chosen && <Help text={`Chốt phương án ${o.nav} làm bố cục của màn: lưu vào task mockup, ghi file quyết định vào thư mục chung và đóng khung xem. Nếu phương án này chưa có khung trạng thái, agent phác thảo vẽ tiếp các trạng thái (một lượt agent).`} />}
        </div>
      </div>
    </div>
  )
}

interface TalkCtx {
  featureId: number
  taskId: number
  slug: string
  docCrs: Record<string, { id: string; base: string }>
  busy: boolean
}

/** The user's questions / feedback on sketches and the agent's answers, as a short chat; the last reply's questions get answer boxes. */
function SketchThread({ items, showScope, talk, onAnswer }: { items: NonNullable<SketchState['thread']>; showScope?: boolean; talk?: TalkCtx | null; onAnswer?: (kind: 'ask' | 'redraw', text: string) => Promise<boolean> }) {
  if (!items.length) return null
  const last = items[items.length - 1]
  const answering = Boolean(onAnswer && talk && !talk.busy)
  // A later turn's suggestion covers an earlier one (the agent writes the whole change again): only the newest is offered.
  const newestChange = items.reduce((at, t, i) => (t.docChange ? i : at), -1)
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-[12.5px] font-semibold text-ink-2">Trao đổi với agent · {items.length}</h3>
      {items.map((t, i) => {
        const key = `sketch:${talk?.slug ?? ''}:${t.at}`
        const superseded = i < newestChange && !talk?.docCrs[key]
        return (
          <div key={t.at} className="flex flex-col gap-1">
            <div className="max-w-[85%] self-end whitespace-pre-wrap rounded-md bg-accent-soft px-2.5 py-1.5 text-[12.5px]">
              <span className="mr-1 text-[11px] text-ink-3">
                {t.kind === 'ask' ? 'Hỏi' : 'Góp ý — vẽ lại'}
                {showScope && !t.option ? ' (chung)' : ''}:
              </span>
              {t.q || '(không ghi gì)'}
            </div>
            {t.a && <div className="max-w-[85%] rounded-md bg-surface-2 px-2.5 py-1.5 text-[12.5px]"><Markdown text={t.a} doc /></div>}
            {t.questions && t.questions.length > 0 && (t !== last || !answering) && (
              <ol className="ml-5 max-w-[85%] list-decimal text-[12px] text-ink-3">
                {t.questions.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ol>
            )}
            {t.docChange && talk && superseded && (
              <details className="self-start rounded-md border border-line bg-surface-2 px-2.5 py-1 text-[12px] text-ink-3">
                <summary className="cursor-pointer">Đề xuất sửa tài liệu ở lượt này đã có bản mới hơn ở lượt sau ↓ — không cần tạo</summary>
                <div className="mt-1 whitespace-pre-wrap">{t.docChange}</div>
              </details>
            )}
            {t.docChange && talk && !superseded && <DocChange featureId={talk.featureId} taskId={talk.taskId} source={key} suggestion={t.docChange} done={talk.docCrs[key]} />}
          </div>
        )
      })}
      {last.questions && last.questions.length > 0 && answering && onAnswer && talk && <AnswerQuestions key={last.at} questions={last.questions} busy={talk.busy} onSend={onAnswer} />}
    </div>
  )
}

export interface PeerChosen {
  app: string
  repoId: string
  screen: string
  option: string
  title: string
  file: string
  frames: number
  /** Same screen name as this one. */
  same: boolean
}

/** What the other app chose: the sketch agent here keeps its direction (flow, states, content), drawn in this app's style. */
function PeerSketches({ featureId, app, peers }: { featureId: number; app: string; peers: PeerChosen[] }) {
  const [all, setAll] = useState(false)
  const same = peers.filter((p) => p.same)
  const shown = all || !same.length ? peers : same
  const url = (rel: string) => `/api/coding/file?featureId=${featureId}&rel=${encodeURIComponent(rel)}`
  return (
    <div className="flex flex-col gap-2 rounded-md border border-accent/40 bg-accent-soft/40 px-3 py-2">
      <p className="text-[12.5px] text-ink-2">
        <b>{[...new Set(peers.map((p) => p.app))].join(', ')}</b> đã chốt phác thảo — agent vẽ màn này sẽ giữ cùng luồng xử lý, trạng thái, thông tin; chỉ theo style / component của <b>{app}</b>. Chỗ cố ý khác agent sẽ nói rõ.
      </p>
      <div className="flex flex-wrap gap-2">
        {shown.map((p) => (
          <Link key={`${p.repoId}:${p.screen}`} href={`/m/coding/${featureId}/mockup?repo=${encodeURIComponent(p.repoId)}&screen=${encodeURIComponent(p.screen)}`} className="flex w-[220px] items-center gap-2 rounded-md border border-line bg-surface px-2 py-1.5 hover:border-accent">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={url(p.file)} alt={`${p.app} — ${p.screen}`} className="h-[96px] w-[44px] shrink-0 rounded bg-white object-contain" />
            <span className="flex min-w-0 flex-col text-[12px]">
              <span className="text-ink-3">{p.app}</span>
              <span className="line-clamp-2 font-medium">{p.screen}</span>
              <span className="line-clamp-2 text-ink-2">
                {p.option} — {p.title}
              </span>
              {p.frames > 0 && <span className="text-ink-3">{p.frames} khung trạng thái</span>}
            </span>
          </Link>
        ))}
      </div>
      {same.length > 0 && peers.length > same.length && (
        <button type="button" className="self-start text-[12px] text-accent-ink underline" onClick={() => setAll(!all)}>
          {all ? 'Chỉ màn cùng tên' : `Xem cả ${peers.length - same.length} màn khác app kia đã chốt`}
        </button>
      )}
    </div>
  )
}

export interface MockupRuleView {
  id: string
  rule: string
  from: string
}

/** The rules every screen of the app follows, settled while mocking up one of them. */
function SharedRules({ taskId, app, rules }: { taskId: number; app: string; rules: MockupRuleView[] }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  return (
    <details className={CARD + ' text-[12.5px]'}>
      <summary className="cursor-pointer font-semibold">
        Quy ước chung của mockup {app} · {rules.length}
      </summary>
      <p className="mt-1 text-ink-3">Agent ghi lại khi bạn chốt điều mà các màn khác cũng phải theo. Mọi lượt phác thảo / mockup sau đều theo các quy ước này; màn đã chốt trước đó được đánh dấu để kiểm tra lại.</p>
      <ul className="mt-1.5 flex flex-col gap-1">
        {rules.map((r) => (
          <li key={r.id} className="flex items-start gap-2">
            <span className="min-w-0 flex-1">
              {r.rule} <span className="text-ink-3">— màn «{r.from}»</span>
            </span>
            <button
              type="button"
              className="text-ink-3 hover:text-crit"
              disabled={busy}
              title="Bỏ quy ước này"
              onClick={() =>
                start(async () => {
                  await dropMockupRuleAction(taskId, r.id)
                  router.refresh()
                })
              }
            >
              ✕
            </button>
            <Help text="Bỏ quy ước này khỏi task mockup: các lượt phác thảo / mockup sau không phải theo nó nữa, cảnh báo kiểm tra lại do nó cũng mất. Không đổi các màn đã vẽ." />
          </li>
        ))}
      </ul>
    </details>
  )
}

/** The mockup agent waits on the user: its question, quick answers, a reply box — without going to the task page. */
function CodeAsk({ ask, shots = [], img, opts = [] }: { ask: { taskId: number; question: string; options: string[]; summary: string }; shots?: string[]; img: (n: string) => string; opts?: Parameters<typeof shotLabel>[1] }) {
  const router = useRouter()
  const taskHref = useTaskHref()
  const [busy, start] = useTransition()
  const [text, setText] = useState('')
  const [msg, setMsg] = useState('')
  const [more, setMore] = useState(false)
  const send = (body: string) =>
    start(async () => {
      const r = await talkAction(ask.taskId, body)
      if (r.needsBranch) return setMsg('Task mockup chưa có nhánh — bấm «Mở task mockup →» để xác nhận tạo nhánh, rồi gửi lại.')
      setMsg(r.ok ? '' : r.message)
      if (r.ok) {
        setText('')
        router.refresh()
      }
    })
  return (
    <section className="flex flex-col gap-2 rounded-lg border-2 border-warn bg-warn-soft px-4 py-3">
      <h2 className="text-[14px] font-semibold text-warn">❓ Agent mockup đang chờ bạn trả lời</h2>
      {ask.question && <div className="text-[13px] font-medium"><Markdown text={ask.question} doc /></div>}
      {shots.length > 0 && (
        // The images the question is about, here — not only further down the page.
        <div className="flex gap-2 overflow-x-auto pb-1">
          {shots.map((n) => (
            <figure key={n} className="flex w-[150px] shrink-0 flex-col gap-1 rounded-md border border-line bg-surface p-1.5">
              <ZoomImg src={img(n)} alt={`${shotLabel(n, opts).title} — ${n}`} className="h-[260px] w-full rounded bg-white object-contain" />
              <figcaption className="line-clamp-2 text-[11.5px] font-medium" title={n}>
                {shotLabel(n, opts).option ? `${shotLabel(n, opts).option} · ` : ''}
                {shotLabel(n, opts).title}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {ask.summary && (
        <div className="text-[12.5px]">
          <button type="button" className="text-accent-ink underline" onClick={() => setMore(!more)}>
            {more ? 'Ẩn tóm tắt lượt vừa rồi' : 'Xem agent đã làm gì'}
          </button>
          {more && <div className="mt-1 max-h-[280px] overflow-auto rounded-md bg-surface px-3 py-2 text-ink-2"><Markdown text={ask.summary} doc /></div>}
        </div>
      )}
      {ask.options.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {ask.options.map((o) => (
            <button key={o} type="button" className={BTN} disabled={busy} onClick={() => send(o)}>
              {o}
            </button>
          ))}
        </div>
      )}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) {
            e.preventDefault()
            send(text)
          }
        }}
        rows={2}
        placeholder="Hoặc trả lời / góp ý chi tiết… (⌘↩ để gửi)"
        className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-[13px]"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN_PRI} disabled={busy || !text.trim()} onClick={() => send(text)}>
          Gửi trả lời
        </button>
        <Help align="left" text="Gửi câu trả lời vào task mockup — agent mockup chạy tiếp một lượt (tốn token) theo trả lời này. Task chưa có nhánh thì phải mở task để xác nhận tạo nhánh trước." />
        <Link href={taskHref(ask.taskId)} className="text-[12.5px] text-accent-ink underline">
          Mở cả cuộc trao đổi
        </Link>
        {msg && <span className="text-[12.5px] text-crit">{msg}</span>}
      </div>
    </section>
  )
}

/** "10:53 15/12" — when the sketch changed. */
function fmtAt(iso: string): string {
  return new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })
}

/** A link to a task from this screen's page: the task page's back button then comes back here, not to the work. */
function useTaskHref() {
  const here = `${usePathname()}?${useSearchParams().toString()}`
  return (taskId: number, query = '') => `/m/coding/t/${taskId}?from=${encodeURIComponent(here)}${query ? `&${query}` : ''}`
}
