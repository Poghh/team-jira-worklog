'use client'

import { LoadingPanel } from '@/app/skeleton'
import type { DepNode, FeatureDeps } from '@/lib/modules/coding/deps'
import type { TaskView } from '@/lib/modules/coding/store'
import Link from 'next/link'
import { useCallback, useEffect, useState, useTransition } from 'react'

import { BTN, BTN_PRI, CARD } from '../code-review/ui'
import { type EmbedView, depsAction, embedSdkAction, forwardRequestAction, pinSdkReleaseAction, sentRequestsAction } from './actions'
import { StatePill } from './home'
import { Help } from './help'

function Node({ n }: { n: DepNode | undefined }) {
  if (!n) return null
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="rounded bg-surface-2 px-1.5 py-[1px] text-[11.5px] text-ink-2">{n.repoName || '?'}</span>
      {n.taskId ? (
        <Link href={`/m/coding/t/${n.taskId}`} className="font-mono text-[12.5px] text-accent-ink hover:underline">
          {n.key}
        </Link>
      ) : (
        <span className="font-mono text-[12.5px]">{n.key}</span>
      )}
      <span className="max-w-[340px] truncate text-[12.5px]" title={n.title}>
        {n.title}
      </span>
      {n.state ? <StatePill s={n.state} cases={n.cases} /> : <span className="rounded-full bg-warn-soft px-2 py-[1px] text-[12px] text-warn">chưa có task</span>}
      {!n.taskId && n.createHref && (
        <Link href={n.createHref} className={BTN_PRI + ' !py-0.5 text-[12px]'}>
          Tạo task code
        </Link>
      )}
    </span>
  )
}

/** The app pins a release that holds all of the SDK task's code: the local build adds nothing. */
const released = (em: EmbedView) => !!em.release?.current && em.pinned === em.release.version

/**
 * How the code tasks depend on each other: pairs (code in two repos built and
 * tested together before merging — SDK ⇄ app) and waits (merged first), with
 * the local SDK in the app worktree for each SDK ⇄ app pair. `focus`: only
 * what touches that task (task page).
 */
export function DepsPanel({ featureId, focus, stamp }: { featureId: number; focus?: number; /** Changes when a task's state may have: read again. */ stamp?: string }) {
  const [data, setData] = useState<{ deps: FeatureDeps; embeds: EmbedView[] } | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  const load = useCallback(async () => {
    const r = await depsAction(featureId)
    if (r.ok && r.deps) setData({ deps: r.deps, embeds: r.embeds ?? [] })
  }, [featureId])
  useEffect(() => {
    void load()
  }, [load, stamp])
  // Folded to one line per pair (remembered): the page's tabs come first, the versions still in sight.
  const [fold, setFold] = useState(false)
  /** A version typed by hand per app task (the guess from the branch name missed, or found none). */
  const [typed, setTyped] = useState<Record<number, string>>({})
  useEffect(() => {
    try {
      setFold(localStorage.getItem('coding.deps.fold') === '1')
    } catch {}
  }, [])
  const toggleFold = () =>
    setFold((x) => {
      try {
        localStorage.setItem('coding.deps.fold', x ? '0' : '1')
      } catch {}
      return !x
    })
  if (!data) return <LoadingPanel title="Phụ thuộc giữa các task" lines={2} note="Đang đọc phụ thuộc…" />
  const byKey = new Map(data.deps.nodes.map((n) => [n.key, n]))
  const me = focus ? data.deps.nodes.find((n) => n.taskId === focus)?.key : undefined
  const edges = data.deps.edges.filter((e) => !focus || e.a === me || e.b === me)
  if (!edges.length) return null
  const pairs = edges.filter((e) => e.kind === 'pair')
  const waits = edges.filter((e) => e.kind === 'wait')
  const embedOf = (a: string, b: string) => data.embeds.find((x) => (x.appLabel === a && x.sdkLabel === b) || (x.appLabel === b && x.sdkLabel === a))
  const embed = (e: EmbedView, op: 'embed' | 'unembed') =>
    start(async () => {
      setMsg(op === 'embed' ? 'Đang nhúng SDK local và chạy xcodegen…' : 'Đang trả gói SDK và chạy xcodegen…')
      const r = await embedSdkAction(e.appTaskId, e.sdkTaskId, op)
      setMsg(r.message)
      await load()
    })
  const pin = (e: EmbedView, agent: boolean, typed?: string) =>
    start(async () => {
      const version = typed ?? e.release?.version
      if (!version) return
      setMsg(`Đang bỏ SDK local, ghim ${version} và chạy xcodegen…`)
      const r = await pinSdkReleaseAction(e.appTaskId, e.sdkTaskId, version, agent, typed !== undefined)
      setMsg(r.message)
      if (r.ok && typed !== undefined) setTyped((x) => ({ ...x, [e.appTaskId]: '' }))
      await load()
    })
  return (
    <section aria-label="Phụ thuộc giữa các task" className={CARD + ' flex flex-col gap-2.5 text-[12.5px]'}>
      <div className="flex items-center gap-2">
        <h3 className="text-[13.5px] font-semibold">Phụ thuộc giữa các task</h3>
        <Help
          align="left"
          text="«Đi cùng» ⇄: hai task ở hai repo phải code và test chung trước khi merge (vd SDK thêm API, iOS dùng API đó). Không chặn tách nhánh; agent mỗi bên đọc được worktree bên kia và ghi yêu cầu cho bên kia; app nhúng bản build SDK local vào worktree app để build / test; case test chung chặn PR cả hai. Đi cùng được khai ở task (ô «Đi cùng») hoặc suy ra từ case test cần task kia. «Đợi» →: task kia phải merge xong mới tách nhánh task này."
        />
        <button type="button" className="ml-auto text-[12px] text-ink-3 hover:text-ink" onClick={() => void load()}>
          Tải lại
        </button>
        <button type="button" className="text-[12px] text-ink-3 hover:text-ink" onClick={toggleFold} aria-expanded={!fold}>
          {fold ? '▸ Mở' : '▾ Thu gọn'}
        </button>
      </div>
      {fold &&
        pairs.map((e) => {
          const em = embedOf(e.a, e.b)
          const warn = em && (!em.release?.current || (em.release && em.pinned !== em.release.version && !em.pinnedNewer) || (em.embedded && em.sdkStale))
          return (
            <button key={`f${e.a}|${e.b}`} type="button" onClick={toggleFold} className="flex flex-wrap items-center gap-2 rounded-md border border-line px-3 py-1.5 text-left hover:border-line-strong">
              <span className="font-mono">{e.a}</span>
              <span className="text-accent-ink">⇄</span>
              <span className="font-mono">{e.b}</span>
              {em?.release && (
                <span className="text-ink-3">
                  · SDK phát hành <Version v={em.release.version} /> · {em.appLabel} ghim <Version v={em.pinned || '?'} dim={em.pinned !== em.release.version} />
                </span>
              )}
              {em?.embedded && <Pill tone="good">đang nhúng SDK local</Pill>}
              {warn && <Pill tone="warn">⚠ cần xem</Pill>}
            </button>
          )
        })}
      {!fold && pairs.map((e) => {
        const em = embedOf(e.a, e.b)
        return (
          <div key={`${e.a}|${e.b}`} className="flex flex-col gap-1.5 rounded-md border border-line px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <Node n={byKey.get(e.a)} />
              <span className="font-semibold text-accent-ink" title="Đi cùng: code và test chung trước khi merge">
                ⇄ đi cùng
              </span>
              <Node n={byKey.get(e.b)} />
            </div>
            <div className="text-[12px] text-ink-3">Vì sao: {e.why}.</div>
            {em ? (
              <div className="flex flex-col overflow-hidden rounded-md border border-line text-[12.5px]">
                <div className="border-b border-line bg-surface-2 px-3 py-1.5 text-[12px] font-semibold text-ink-2">Gói SDK dùng cho {em.appLabel}</div>
                {!em.supported ? (
                  <div className="px-3 py-2 text-ink-2">App không dùng xcodegen / không thấy gói SDK — nhúng tay.</div>
                ) : (
                  <div className="grid grid-cols-[150px_1fr] items-start gap-x-3 gap-y-2 px-3 py-2">
                    {/* The local build of the SDK task, embedded in the app's worktree or not. */}
                    <span className="pt-0.5 text-ink-3">Bản build local</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {em.embedded ? <Pill tone="good">đang nhúng · bản build {em.sdkLabel}</Pill> : <Pill tone={released(em) ? 'muted' : 'warn'}>{released(em) ? 'không cần nhúng' : 'chưa nhúng'}</Pill>}
                      {!em.sdkBuilt && <Pill tone="warn">{em.sdkLabel} chưa có bản build</Pill>}
                      {em.sdkBuilt && em.sdkTarget === 'sim' && <Pill tone="muted">chỉ simulator</Pill>}
                      {em.sdkBuilt && em.sdkTarget === 'device' && <Pill tone="muted">chỉ máy thật</Pill>}
                      {em.embedded && em.sdkStale && <Pill tone="warn">SDK đã sửa sau bản build — build lại</Pill>}
                      <span className="ml-auto flex items-center gap-1.5">
                        {!em.embedded && (
                          <>
                            <button type="button" className={(released(em) ? BTN : BTN_PRI) + ' !py-0.5 text-[12px]'} disabled={busy || !em.sdkBuilt} onClick={() => embed(em, 'embed')}>
                              Nhúng vào {em.appLabel}
                            </button>
                            <Help align="left" text={`Sửa project.yml trong worktree ${em.appLabel}: gói SDK trỏ \`path:\` tới ${em.packageDir} (dòng cũ giữ lại dạng comment SDK-LOCAL), rồi chạy xcodegen. Mở / build lại trong Xcode là chạy app với code SDK của ${em.sdkLabel}. Khi đang nhúng, app không cho commit task app — bấm «Bỏ SDK local» trước.${em.sdkTarget === 'sim' ? ' Bản build hiện chỉ cho simulator: app chỉ chạy được trên máy ảo.' : em.sdkTarget === 'device' ? ' Bản build hiện chỉ cho máy thật: app không chạy được trên simulator.' : ''}`} />
                          </>
                        )}
                        {!em.sdkBuilt && (
                          <Link href={`/m/coding/t/${em.sdkTaskId}?tab=test`} className={BTN + ' !py-0.5 text-[12px]'}>
                            Build SDK ở {em.sdkLabel}
                          </Link>
                        )}
                        {em.embedded && (
                          <>
                            <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy} onClick={() => embed(em, 'unembed')}>
                              Bỏ SDK local
                            </button>
                            <Help align="left" text="Trả project.yml về gói SDK đã phát hành, chạy xcodegen, đưa các Package.resolved (sạch trước khi nhúng) về bản đã commit. Làm trước khi commit task app." />
                          </>
                        )}
                      </span>
                    </div>

                    {em.release && (
                      <>
                        <span className="pt-0.5 text-ink-3">Bản phát hành mới nhất</span>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <Version v={em.release.version} />
                            <span className="text-[11.5px] text-ink-3">
                              {em.release.source === 'github' ? 'GitHub Actions' : 'Release SDK'} · {new Date(em.release.at * 1000).toLocaleString('vi-VN')}
                            </span>
                            {em.release.current ? <Pill tone="good">có đủ code SDK hiện tại</Pill> : <Pill tone="warn">thiếu code mới</Pill>}
                          </span>
                          <span className="truncate text-[11.5px] text-ink-3" title={em.release.title}>
                            từ commit <span className="font-mono text-ink-2">{em.release.commitSha.slice(0, 9)}</span> {em.release.title}
                          </span>
                        </div>

                        <span className="pt-0.5 text-ink-3">{em.appLabel} đang ghim</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Version v={em.pinned || '?'} dim={em.pinned !== em.release.version} />
                          {em.pinned === em.release.version ? (
                            em.embedded ? <Pill tone="muted">đang dùng SDK local thay</Pill> : <Pill tone="good">✓ đúng bản mới nhất</Pill>
                          ) : em.pinnedNewer ? (
                            <Pill tone="muted">mới hơn bản của {em.sdkLabel}</Pill>
                          ) : (
                            <Pill tone="warn">cũ hơn bản mới nhất</Pill>
                          )}
                          {((em.pinned !== em.release.version && !em.pinnedNewer) || em.embedded) && (
                            <span className="ml-auto flex items-center gap-1.5">
                              <button type="button" className={BTN_PRI + ' !py-0.5 text-[12px]'} disabled={busy} onClick={() => pin(em, true)}>
                                Ghim bản mới + nhờ agent build / test
                              </button>
                              <button type="button" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy} onClick={() => pin(em, false)}>
                                Chỉ ghim
                              </button>
                              <Help
                                align="left"
                                text={`Bỏ SDK local (nếu đang nhúng), ghi exactVersion: ${em.release.version} cho gói SDK trong project.yml của ${em.appLabel}, chạy xcodegen. «+ nhờ agent» thì agent ${em.appLabel} chạy một lượt (tốn chi phí): resolve package để Package.resolved trỏ bản mới, build, chạy unit test, sửa nếu API khác bản local, và thêm commit riêng cho đổi version. «Chỉ ghim» thì không gọi agent — bạn build / commit sau.`}
                              />
                            </span>
                          )}
                        </div>
                      </>
                    )}

                    <span className="pt-1 text-ink-3">{em.release ? 'Bản khác' : 'Bản phát hành'}</span>
                    <div className="flex min-w-0 flex-col gap-1">
                      {!em.release && (
                        <span className="text-[11.5px] text-ink-3">
                          Chưa thấy bản phát hành của nhánh {em.sdkLabel} (Release SDK / GitHub Actions — đoán theo tên nhánh). {em.appLabel} đang ghim <Version v={em.pinned || '?'} dim />.
                        </span>
                      )}
                      <form
                        className="flex flex-wrap items-center gap-1.5"
                        onSubmit={(ev) => {
                          ev.preventDefault()
                          const v = (typed[em.appTaskId] ?? '').trim()
                          if (v) pin(em, false, v)
                        }}
                      >
                        <input
                          value={typed[em.appTaskId] ?? ''}
                          onChange={(ev) => setTyped((x) => ({ ...x, [em.appTaskId]: ev.target.value }))}
                          placeholder="Tự nhập phiên bản, vd 2026.12.24-ctalkvt7442.1"
                          aria-label={`Phiên bản SDK cho ${em.appLabel}`}
                          className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-[12px] sm:max-w-[320px]"
                        />
                        <button type="button" className={BTN_PRI + ' !py-0.5 text-[12px]'} disabled={busy || !(typed[em.appTaskId] ?? '').trim()} onClick={() => pin(em, true, (typed[em.appTaskId] ?? '').trim())}>
                          Ghim + nhờ agent build / test
                        </button>
                        <button type="submit" className={BTN + ' !py-0.5 text-[12px]'} disabled={busy || !(typed[em.appTaskId] ?? '').trim()}>
                          Chỉ ghim
                        </button>
                        <Help align="left" text="App đoán bản phát hành của nhánh SDK theo tên nhánh (quy tắc đặt tên của Release SDK) và theo commit. Đặt tên khác quy tắc thì app không thấy — nhập đúng tên phiên bản ở đây (app kiểm có release đó trên GitHub), rồi ghim như bản app tìm được." />
                      </form>
                    </div>
                  </div>
                )}
                {em.supported && em.release && !em.release.current && (
                  <div className="border-t border-warn/30 bg-warn-soft/40 px-3 py-2 text-[12px]">
                    <div className="text-warn">
                      ⚠ Bản phát hành chưa có{' '}
                      {[em.release.after.length ? `${em.release.after.length} commit mới nhất của ${em.sdkLabel}` : '', em.release.dirty ? 'thay đổi chưa commit' : ''].filter(Boolean).join(' và ') || 'code mới nhất'} — phát hành lại nếu phần đó cần cho app.
                    </div>
                    {em.release.after.length > 0 && (
                      <ul className="mt-1 flex flex-col gap-0.5">
                        {em.release.after.map((c) => (
                          <li key={c.sha} className="flex gap-2 text-ink-2">
                            <span className="font-mono text-ink-3">{c.sha.slice(0, 9)}</span>
                            <span className="truncate">{c.title}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            ) : null}
            {!em &&
              byKey.get(e.a)?.taskId &&
              byKey.get(e.b)?.taskId && <div className="text-[12px] text-ink-3">SDK local: nhúng được khi cả hai task đã có worktree (cho agent chạy lần đầu).</div>}
          </div>
        )
      })}
      {!fold && waits.map((e) => (
        <div key={`w${e.a}|${e.b}`} className="flex flex-wrap items-center gap-2 rounded-md border border-line px-3 py-2">
          <Node n={byKey.get(e.a)} />
          <span className="font-semibold text-ink-2" title="Đợi: task kia merge xong mới tách nhánh task này">
            → đợi merge
          </span>
          <Node n={byKey.get(e.b)} />
        </div>
      ))}
      {msg && <div className="text-ink-2">{msg}</div>}
    </section>
  )
}

function Pill({ tone, children }: { tone: 'good' | 'warn' | 'muted'; children: React.ReactNode }) {
  const cls = tone === 'good' ? 'bg-good-soft text-good' : tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-surface-2 text-ink-3'
  return <span className={'rounded-full px-2 py-[1px] text-[11.5px] ' + cls}>{children}</span>
}

function Version({ v, dim = false }: { v: string; dim?: boolean }) {
  return <span className={'rounded border px-1.5 py-[1px] font-mono text-[12px] ' + (dim ? 'border-line text-ink-2' : 'border-accent/40 bg-accent-soft text-accent-ink')}>{v}</span>
}

/** What this task's agent asked the task it goes with to change — forwarded on a click. */
export function RequestsPanel({ task: t, onSent }: { task: TaskView; onSent: () => void }) {
  const reqs = t.result?.requests ?? []
  const [sent, setSent] = useState<Record<string, number>>({})
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  useEffect(() => {
    void sentRequestsAction(t.id).then((r) => setSent(r.sent ?? {}))
  }, [t.id, t.updatedAt])
  if (!reqs.length) return null
  const idOf = async (key: string, text: string) => {
    const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${key}|${text}`))
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12)
  }
  return (
    <section aria-label="Yêu cầu cho task đi cùng" className={CARD + ' flex flex-col gap-2 text-[12.5px]'}>
      <div className="flex items-center gap-2">
        <h3 className="text-[13.5px] font-semibold">Yêu cầu cho task đi cùng</h3>
        <Help align="left" text="Agent của task này ghi những gì task bên kia (repo khác) phải đổi để hai bên khớp. Bấm gửi: một lượt agent của task kia (tốn token), kèm đường dẫn worktree task này để nó đọc. Agent không tự sửa repo của task khác." />
      </div>
      {reqs.map((r, i) => (
        <RequestRow key={i} r={r} sentAt={sent} idOf={idOf} busy={busy} onSend={() => start(async () => {
          const x = await forwardRequestAction(t.id, i)
          setMsg(x.message || (x.ok ? 'Đã gửi.' : ''))
          const s = await sentRequestsAction(t.id)
          setSent(s.sent ?? {})
          onSent()
        })} />
      ))}
      {msg && <div className="text-ink-2">{msg}</div>}
    </section>
  )
}

function RequestRow({ r, sentAt, idOf, busy, onSend }: { r: { key: string; text: string }; sentAt: Record<string, number>; idOf: (k: string, t: string) => Promise<string>; busy: boolean; onSend: () => void }) {
  const [id, setId] = useState('')
  useEffect(() => {
    void idOf(r.key, r.text).then(setId)
  }, [r.key, r.text, idOf])
  const at = id ? sentAt[id] : undefined
  return (
    <div className="flex flex-wrap items-start gap-2 rounded-md border border-line px-3 py-2">
      <span className="font-mono text-accent-ink">→ {r.key}</span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap">{r.text}</span>
      {at ? (
        <span className="text-[12px] text-good">đã gửi {new Date(at * 1000).toLocaleString('vi-VN')}</span>
      ) : (
        <button type="button" className={BTN_PRI + ' !py-0.5 text-[12px]'} disabled={busy} onClick={onSend}>
          Gửi sang agent {r.key}
        </button>
      )}
    </div>
  )
}
