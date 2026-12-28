'use client'

import type { TaskTesting } from '@/lib/modules/coding/testing'
import type { TestToolView } from '@/lib/modules/coding/test-tools'
import { namesIn, toolOf } from '@/lib/modules/coding/test-tool-model'
import { createContext, useCallback, useContext, useEffect, useState, useTransition } from 'react'

import { BTN, BTN_GHOST, BTN_PRI, INPUT } from '../code-review/ui'
import { startToolAction, stopToolAction, testToolsAction, toolForCaseAction, toolPrefsAction, trustToolCertAction } from './actions'
import { Help } from './help'
import { useCaseActs } from './mate-context'
import { ToolPanel } from './tool-panel'

const small = ' !py-0.5 text-[12px]'

interface Scope {
  featureId: number
  tools: TestToolView[] | null
  names: Record<string, string>
  /** Accounts on the test device, read from the recorded logs. */
  seen: string[]
  err: string
  load: () => Promise<void>
}
const Tools = createContext<Scope>({ featureId: 0, tools: null, names: {}, seen: [], err: '', load: async () => {} })

/** The work's tools read once for the whole list: the card above and the button in each case show the same state. */
export function ToolsScope({ featureId, children }: { featureId: number; children: React.ReactNode }) {
  const [got, setGot] = useState<Pick<Scope, 'tools' | 'names' | 'seen' | 'err'>>({ tools: null, names: {}, seen: [], err: '' })
  const load = useCallback(async () => {
    const r = await testToolsAction(featureId)
    setGot((x) => (r.ok ? { tools: r.tools ?? [], names: r.names ?? {}, seen: r.seen ?? [], err: '' } : { ...x, err: r.message }))
  }, [featureId])
  useEffect(() => {
    void load()
  }, [load])
  const on = !!got.tools?.some((x) => x.state === 'running')
  useEffect(() => {
    if (!on) return
    const id = setInterval(() => document.visibilityState === 'visible' && void load(), 15_000)
    return () => clearInterval(id)
  }, [on, load])
  return <Tools.Provider value={{ featureId, ...got, load }}>{children}</Tools.Provider>
}

/** A case that has a tool: its setup, then one button that turns the tool on with this case's values. */
export function CaseTool({ c, children }: { c: { title: string; setup: string } | null; children: (has: boolean, panel: boolean) => React.ReactNode }) {
  const { tools } = useContext(Tools)
  const x = c && tools ? toolOf(tools, c) : undefined
  return (
    <>
      {children(!!x, !!x?.panel)}
      {x && c && <CaseSwitch key={x.hash} x={x} title={c.title} />}
    </>
  )
}

function CaseSwitch({ x, title }: { x: TestToolView; title: string }) {
  const { featureId, names, seen, load } = useContext(Tools)
  const own = x.cases.find((c) => c.title === title)
  // With a panel the account is picked there, and one run serves every case.
  const need = x.panel || !own ? [] : namesIn(own.values)
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  // A new name for what is most often the same account: offered, seen before it is used.
  const known = [...new Set([...Object.values(names), ...seen])]
  const val = (n: string) => typed[n] ?? names[n] ?? (need.length === 1 ? (names['Tài khoản thứ nhất'] ?? known[0] ?? '') : '')
  const running = x.state === 'running'
  const here = running && (x.panel ? !x.outdated : x.onFor === title)
  const run = (act: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await act()
      setMsg(r.message)
      await load()
    })
  const listId = `tool-acc-${x.slug}`
  return (
    <div className={'flex flex-col gap-1.5 rounded-md border px-3 py-2 text-[12.5px] ' + (here ? 'border-accent/50 bg-accent-soft/40' : 'border-line')}>
      <div className="flex flex-wrap items-end gap-2">
        {!here &&
          need.map((n) => (
            <label key={n} className="flex min-w-[200px] flex-col gap-0.5">
              <span>{n}</span>
              <input className={INPUT + ' text-[12.5px]'} list={listId} value={val(n)} onChange={(e) => setTyped((v) => ({ ...v, [n]: e.target.value }))} placeholder="@ten-tai-khoan" />
              {seen.length > 0 && (
                <span className="flex flex-wrap items-center gap-1 text-[12px] text-ink-3">
                  Có trên máy test:
                  {seen.map((a) => (
                    <button key={a} type="button" className={BTN_GHOST + small + ' font-mono'} aria-pressed={val(n) === a} onClick={() => setTyped((v) => ({ ...v, [n]: a }))}>
                      {a}
                    </button>
                  ))}
                </span>
              )}
            </label>
          ))}
        <datalist id={listId}>
          {known.map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
        {here ? (
          <>
            <span className="self-center">
              {x.panel ? (
                <>
                  <b className="text-accent-ink">Tool đang bật.</b> Bấm nút bên dưới để đổi tình huống, không cần tắt bật tool.
                </>
              ) : (
                <>
                  <b className="text-accent-ink">Tool đang bật cho case này.</b> Tắt hẳn app rồi mở lại.
                </>
              )}
            </span>
            <button type="button" className={BTN + small} disabled={busy} onClick={() => run(() => stopToolAction(featureId, x.slug))}>
              Tắt tool
            </button>
          </>
        ) : (
          <button type="button" className={BTN_PRI + ' text-[12px]'} disabled={busy || !x.accepted || !!x.missing || need.some((n) => !val(n).trim())} onClick={() => run(() => toolForCaseAction(featureId, x.slug, x.hash, title, Object.fromEntries(need.map((n) => [n, val(n)]))))}>
            {busy ? 'Đang bật…' : x.panel ? (running ? 'Bật lại với bản mới' : 'Bật tool') : 'Bật tool cho case này'}
          </button>
        )}
      </div>
      {x.panel && own?.press && (
        <p>
          <b>Ở case này:</b> {own.press.split('`').map((t, i) => (i % 2 ? <code key={i} className="font-mono">{t}</code> : t))}
        </p>
      )}
      {here && x.panel && <ToolPanel featureId={featureId} slug={x.slug} title={x.title} html={x.panel} />}
      {!x.accepted && (
        <div className="flex flex-col gap-1.5">
          <span className="text-warn">Script mới hoặc vừa đổi: duyệt một lần rồi bật được.</span>
          <details>
            <summary className="cursor-pointer text-ink-2">Đọc script{x.hosts.length > 0 && <span className="text-ink-3"> · chỉ đọc được {x.hosts.join(', ')}</span>}</summary>
            <pre className="mt-1 max-h-80 overflow-auto rounded border border-line bg-surface-2/40 p-2 font-mono text-[11.5px]">{x.panel ? `${x.script}\n\n--- Bảng điều khiển (HTML) ---\n${x.panel}` : x.script}</pre>
          </details>
          <button type="button" className={BTN_PRI + small + ' self-start'} disabled={busy} onClick={() => run(() => toolPrefsAction(featureId, x.slug, { accepted: x.hash }))}>
            Tôi đã đọc script, cho chạy trên máy tôi
          </button>
        </div>
      )}
      {!here && running && !x.panel && <span className="text-ink-3">Tool đang bật cho {x.onFor ? `case «${x.onFor}»` : 'giá trị tự điền'}. Bấm nút trên thì đổi sang case này.</span>}
      {msg && <span className="text-crit">{msg}</span>}
    </div>
  )
}

/**
 * The proxy tools of this task's cases. Only for cases the agent says need a proxy: a task without any shows nothing,
 * and asking for a tool is one press.
 */
export function TestTools({ t, featureId, onChanged }: { t: TaskTesting; featureId: number; onChanged: () => void }) {
  const { askTool } = useCaseActs()
  const { tools, err, load } = useContext(Tools)
  const [msg, setMsg] = useState('')
  const [busy, start] = useTransition()
  if (!tools) return err ? <div className="text-[12.5px] text-crit">{err}</div> : null
  const manual = [...t.cases, ...t.foreign].filter((c) => c.source === 'agent' && c.kind === 'manual')
  // One left on is always shown: it has to be turned off somewhere.
  const used = tools.filter((x) => x.state === 'running' || manual.some((c) => toolOf(tools, c)?.slug === x.slug))
  const need = t.cases.filter((c) => c.source === 'agent' && c.kind === 'manual' && c.needsProxy && c.state !== 'pass' && c.state !== 'skip' && !toolOf(tools, c))
  const waiting = t.casesTurn?.state === 'running' || t.casesTurn?.state === 'queued'
  const canAsk = t.coded && t.hasWorktree && !waiting
  if (!used.length && !need.length) return null
  return (
    <section aria-label="Tool test" className="flex flex-col gap-2 rounded-md border border-line px-3 py-2 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13px]">Tool test</b>
        <span className="text-ink-2" title={need.map((c) => c.title).join('\n') || undefined}>
          {need.length ? `${need.length} case cần proxy mà chưa có tool.` : 'Cho các case cần proxy.'}
        </span>
        <Help text="Chỉ dành cho case phải đổi phản hồi của server qua proxy (vd phiên hết hạn). Agent tự đánh giá case nào cần. Thấy đánh giá chưa đúng thì mở case đó, bấm «Trao đổi / nhờ viết lại case này» và nói rõ. Viết tool là một lượt agent (tốn token), không sửa code. Script lưu trong thư mục chung của việc, chỉ chạy khi bạn đã đọc và bấm Bật." />
        {need.length > 0 && canAsk && (
          <button
            type="button"
            className={BTN + small + ' ml-auto'}
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await askTool(
                  t.taskId,
                  need.map((c) => c.id),
                  '',
                )
                setMsg(r.ok ? '' : r.message)
                onChanged()
              })
            }
          >
            {busy ? 'Đang gửi…' : 'Nhờ agent viết tool'}
          </button>
        )}
      </div>
      {msg && <span className="text-crit">{msg}</span>}
      {used.map((x) => (
        <Tool key={`${x.slug}:${x.hash}`} x={x} featureId={featureId} taskId={t.taskId} canAsk={canAsk} reload={load} onChanged={onChanged} />
      ))}
    </section>
  )
}

function Tool({ x, featureId, taskId, canAsk, reload, onChanged }: { x: TestToolView; featureId: number; taskId: number; canAsk: boolean; reload: () => Promise<void>; onChanged: () => void }) {
  const { askTool } = useCaseActs()
  const [values, setValues] = useState(x.values)
  const [port, setPort] = useState(String(x.port))
  const [lan, setLan] = useState(x.lan)
  const [fixing, setFixing] = useState(false)
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, start] = useTransition()
  const on = x.state === 'running'
  const proxy = x.runner === 'mitmproxy'
  const go = (act: () => Promise<{ ok: boolean; message: string }>, done = '') =>
    start(async () => {
      const r = await act()
      setMsg(r.message || done ? { ok: r.ok, text: r.message || done } : null)
      await reload()
    })
  const [panelOpen, setPanelOpen] = useState(true)
  const byCase = x.cases.some((c) => Object.keys(c.values).length > 0)
  const turnOn = (
    <button type="button" className={(byCase ? BTN : BTN_PRI) + small} disabled={busy || !x.accepted || !!x.missing} title={x.accepted ? undefined : 'Đọc và duyệt script trước'} onClick={() => go(() => startToolAction(featureId, x.slug, x.hash, { values, port: Number(port), lan }))}>
      {busy ? 'Đang bật…' : byCase ? 'Bật với giá trị này' : 'Bật'}
    </button>
  )
  const fields = x.options.map((o) => (
    <label key={o.key} className="flex min-w-[220px] flex-1 flex-col gap-0.5">
      <span>
        {o.label}
        {o.required && <span className="text-crit"> *</span>}
      </span>
      <input className={INPUT + ' text-[12.5px]'} value={values[o.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [o.key]: e.target.value }))} />
      {o.hint && <span className="text-[11.5px] text-ink-3">{o.hint}</span>}
    </label>
  ))
  const host = lan ? x.lanIp || 'IP của máy Mac' : '127.0.0.1'
  return (
    <div className={'flex flex-col gap-2 rounded-md border px-3 py-2 ' + (on ? 'border-accent/50 bg-accent-soft/40' : 'border-line')}>
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13px]">{x.title}</b>
        <span className={'rounded-full px-2 py-[1px] text-[12px] ' + (on ? 'bg-accent-soft text-accent-ink' : x.state === 'failed' ? 'bg-crit-soft text-crit' : 'bg-surface-2 text-ink-3')}>
          {on ? `Đang bật từ ${new Date(x.startedAt * 1000).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}` : x.state === 'failed' ? 'Đã dừng ngoài ý muốn' : 'Đang tắt'}
        </span>
        {x.cases.length > 0 && (
          <span className="text-ink-3" title={x.cases.map((c) => c.title).join('\n')}>
            dùng cho {x.cases.length} case
          </span>
        )}
        <span className="ml-auto flex items-center gap-1.5">
          {on ? (
            <button type="button" className={BTN_PRI + small} disabled={busy} onClick={() => go(() => stopToolAction(featureId, x.slug), proxy ? 'Đã tắt. Nhớ tắt proxy trên máy test, không thì máy đó mất mạng.' : 'Đã tắt.')}>
              Tắt
            </button>
          ) : x.panel ? (
            // Nothing is changed until a button of the panel is pressed: no values to give.
            <button type="button" className={BTN_PRI + small} disabled={busy || !x.accepted || !!x.missing} title={x.accepted ? undefined : 'Đọc và duyệt script trước'} onClick={() => go(() => startToolAction(featureId, x.slug, x.hash, { values: Object.fromEntries(x.options.map((o) => [o.key, o.value])), port: Number(port), lan }))}>
              {busy ? 'Đang bật…' : 'Bật tool'}
            </button>
          ) : byCase ? null : (
            turnOn
          )}
        </span>
      </div>
      <p className="text-ink-2">{x.about}</p>
      {proxy && !on && (
        <p className="rounded border border-warn/50 bg-warn-soft/40 px-2 py-1 text-warn">
          <b>Tool đang tắt.</b> {lan ? 'iPhone' : 'Máy Mac'} còn đặt proxy thì app mất mạng: {!x.accepted ? 'duyệt script bên dưới, bật tool' : x.panel ? 'bật tool trước' : 'bật tool ở case cần test trước'} rồi mới đặt proxy.
        </p>
      )}
      {byCase && !on && x.accepted && (
        <p>
          {x.panel ? (
            <>
              Bấm <b>«Bật tool»</b> ở trên, hoặc ngay trong case. Bật một lần dùng cho mọi case: đổi tình huống bằng nút trong bảng điều khiển.
            </>
          ) : (
            <>
              Mở case cần test bên dưới rồi bấm <b>«Bật tool cho case này»</b>: các giá trị đã đặt sẵn, chỉ điền tên tài khoản một lần.
            </>
          )}
        </p>
      )}
      {on && x.onFor && !x.panel && <p>Đang bật cho case «{x.onFor}».</p>}
      {on && x.panel && !x.outdated && (
        <details open={panelOpen} onToggle={(e) => setPanelOpen(e.currentTarget.open)}>
          <summary className="cursor-pointer font-medium text-accent-ink">Bảng điều khiển</summary>
          {panelOpen && <ToolPanel featureId={featureId} slug={x.slug} title={x.title} html={x.panel} />}
        </details>
      )}
      {x.outdated && <p className="text-warn">Script đã đổi sau khi bật: tắt, đọc bản mới rồi bật lại.</p>}
      {x.missing && (
        <p className="text-warn">
          Máy chưa có chương trình để chạy tool. Chạy trong Terminal: <code className="font-mono">{x.missing}</code>
        </p>
      )}
      {!on && byCase && x.options.length > 0 && (
        <details>
          <summary className="cursor-pointer text-ink-2">Tự điền giá trị (không theo case)</summary>
          <div className="mt-1 flex flex-wrap items-end gap-3">
            {fields}
            {turnOn}
          </div>
        </details>
      )}
      {!on && (proxy || (!byCase && x.options.length > 0)) && (
        <div className="flex flex-wrap items-end gap-3">
          {!byCase && fields}
          {proxy && (
            <label className="flex flex-col gap-0.5">
              <span>Test trên</span>
              <select className={INPUT + ' text-[12.5px]'} value={lan ? 'lan' : 'sim'} onChange={(e) => {
                  const v = e.target.value === 'lan'
                  setLan(v)
                  go(() => toolPrefsAction(featureId, x.slug, { lan: v }))
                }}>
                <option value="sim">Simulator trên máy này</option>
                <option value="lan">iPhone / iPad thật (cùng Wi-Fi)</option>
              </select>
            </label>
          )}
          {proxy && (
            <label className="flex w-24 flex-col gap-0.5">
              <span>Cổng</span>
              <input className={INPUT + ' text-[12.5px]'} inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} onBlur={() => Number(port) !== x.port && go(() => toolPrefsAction(featureId, x.slug, { port: Number(port) }))} />
            </label>
          )}
        </div>
      )}
      <details open={!x.accepted && !on}>
        <summary className="cursor-pointer text-ink-2">
          {x.accepted ? 'Xem script' : 'Đọc script trước khi bật lần đầu'}
          {x.hosts.length > 0 && <span className="text-ink-3"> · chỉ đọc được {x.hosts.join(', ')}</span>}
        </summary>
        <pre className="mt-1 max-h-80 overflow-auto rounded border border-line bg-surface-2/40 p-2 font-mono text-[11.5px]">{x.panel ? `${x.script}\n\n--- Bảng điều khiển (HTML) ---\n${x.panel}` : x.script}</pre>
      </details>
      {!x.accepted && !on && (
        <button type="button" className={BTN_PRI + small + ' self-start'} disabled={busy} onClick={() => go(() => toolPrefsAction(featureId, x.slug, { accepted: x.hash }))}>
          Tôi đã đọc script, cho chạy trên máy tôi
        </button>
      )}
      {proxy && (
        <details open={on}>
          <summary className="cursor-pointer text-ink-2">Đặt proxy trên máy test</summary>
          <ol className="mt-1 flex list-decimal flex-col gap-1 pl-5 leading-relaxed">
            {lan ? (
              <>
                <li>Khi tool bật, mọi máy cùng mạng đều dùng được proxy này: chỉ bật ở mạng tin cậy, test xong thì tắt.</li>
                <li>
                  iPhone cùng Wi-Fi với máy Mac: Cài đặt → Wi-Fi → (i) của mạng → Định cấu hình proxy → Thủ công, máy chủ <b>{host}</b>, cổng <b>{port}</b>.
                </li>
                <li>Lần đầu: mở Safari vào mitm.it, tải chứng chỉ iOS. Cài ở Cài đặt → Cài đặt chung → VPN & Quản lý thiết bị, rồi bật tin cậy ở Cài đặt chung → Giới thiệu → Cài đặt tin cậy chứng nhận.</li>
              </>
            ) : (
              <>
                <li>
                  Máy Mac: Cài đặt hệ thống → Mạng → Wi-Fi → Chi tiết → Proxy, bật HTTP và HTTPS với <b>{host}</b>, cổng <b>{port}</b>. Cả máy Mac đi qua proxy trong lúc này.
                </li>
                <li>
                  Lần đầu, khi simulator đang mở:{' '}
                  <button type="button" className={BTN + small} disabled={busy} onClick={() => go(() => trustToolCertAction())}>
                    Cài chứng chỉ vào simulator
                  </button>
                </li>
              </>
            )}
            <li>Tắt hẳn app rồi mở lại: app chỉ nhận proxy lúc mở.</li>
            <li>Test xong: tắt proxy trên máy trước, rồi tắt tool.{lan && ' Không test nữa thì gỡ luôn chứng chỉ trên iPhone.'}</li>
          </ol>
        </details>
      )}
      {x.use && (
        <details>
          <summary className="cursor-pointer text-ink-2">Lưu ý khi dùng</summary>
          <div className="mt-1 leading-relaxed whitespace-pre-wrap">{x.use}</div>
        </details>
      )}
      {x.state !== 'off' && (
        <details open={x.state === 'failed'}>
          <summary className="cursor-pointer text-ink-2">Log của tool</summary>
          <pre className="mt-1 max-h-60 overflow-auto rounded border border-line bg-surface-2/40 p-2 font-mono text-[11.5px] whitespace-pre-wrap">{x.log || 'Chưa có dòng nào.'}</pre>
          <button type="button" className={BTN_GHOST + small + ' mt-1'} onClick={() => void reload()}>
            Đọc lại log
          </button>
        </details>
      )}
      {canAsk &&
        (fixing ? (
          <div className="flex flex-wrap items-start gap-2">
            <textarea rows={2} autoFocus className={INPUT + ' min-w-[260px] flex-1 text-[12.5px]'} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Tool sai chỗ nào, vd: bật rồi mà app không ra màn «Đăng nhập lại»" aria-label="Tool sai chỗ nào" />
            <button
              type="button"
              className={BTN_PRI + ' text-[12px]'}
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const r = await askTool(taskId, [], note, x.slug)
                  if (!r.ok) return setMsg({ ok: false, text: r.message })
                  setFixing(false)
                  setNote('')
                  onChanged()
                })
              }
            >
              Gửi kèm log
            </button>
            <button type="button" className={BTN_GHOST + ' text-[12px]'} onClick={() => setFixing(false)}>
              Thôi
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={BTN_GHOST + small + ' self-start'}
            onClick={() => {
              if (proxy && !x.panel && !note) setNote('Thêm bảng điều khiển để tôi tự đổi tình huống khi tool đang bật.')
              setFixing(true)
            }}
          >
            {proxy && !x.panel ? 'Nhờ agent sửa tool / thêm bảng điều khiển' : 'Nhờ agent sửa tool'}
          </button>
        ))}
      {msg && <div className={msg.ok ? 'text-ink-2' : 'text-crit'}>{msg.text}</div>}
    </div>
  )
}
