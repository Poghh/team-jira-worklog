/*
 * The control panel of a test tool: HTML the agent wrote, shown on the page in a closed frame (no network, no access to
 * the page or its cookies). It can only send named commands to its own script and draw the state the script gives back.
 * Pure, client-safe.
 */

export const PANEL_MAX = 100_000
export const COMMAND = /^[a-z0-9][a-z0-9-]{0,40}$/

/** The page's colours the panel may use, under the same names. */
export const PANEL_COLORS = ['surface', 'surface-2', 'line', 'line-strong', 'ink', 'ink-2', 'ink-3', 'accent', 'accent-soft', 'accent-ink', 'warn', 'warn-soft', 'crit', 'crit-soft', 'good', 'good-soft']

const CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:"

const STYLE = `*{box-sizing:border-box}
body{margin:0;padding:2px;font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--ink);background:transparent}
button{font:inherit;color:var(--ink);background:var(--surface);border:1px solid var(--line-strong);border-radius:6px;padding:4px 10px;cursor:pointer}
button:hover{background:var(--surface-2)}
button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
button:disabled{opacity:.5;cursor:default}
button[aria-pressed="true"]{background:var(--accent-soft);color:var(--accent-ink);border-color:var(--accent)}`

/** `tool.send(name, data)` presses, `tool.onState(fn)` draws. */
const SCRIPT = `window.tool=(function(){
var fns=[],last,has=false;
addEventListener('message',function(e){if(e.source!==parent||!e.data||e.data.tool!=='state')return;last=e.data.state;has=true;fns.forEach(function(f){f(last)})});
addEventListener('load',function(){
var size=function(){parent.postMessage({tool:'height',height:Math.ceil(document.body.getBoundingClientRect().height)+4},'*')};
new ResizeObserver(size).observe(document.body);size();parent.postMessage({tool:'ready'},'*')});
return{send:function(name,data){parent.postMessage({tool:'send',name:name,data:data||{}},'*')},onState:function(f){fns.push(f);if(has)f(last)}}})()`

export function panelDocument(panel: string, colors: Record<string, string>): string {
  // Values come from the page's own stylesheet; still nothing that could close the style element.
  const vars = Object.entries(colors).map(([k, v]) => `--${k}:${v.replace(/[<>;{}]/g, '')}`)
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><style>:root{${vars.join(';')}}${STYLE}</style><script>${SCRIPT}</script></head><body>${panel}</body></html>`
}

export type PanelMessage = { tool: 'ready' } | { tool: 'height'; height: number } | { tool: 'send'; name: string; data: Record<string, unknown> }

/** What a panel may say; anything else is dropped. */
export function panelMessage(raw: unknown): PanelMessage | null {
  const m = (raw ?? {}) as { tool?: unknown; height?: unknown; name?: unknown; data?: unknown }
  if (m.tool === 'ready') return { tool: 'ready' }
  if (m.tool === 'height' && Number.isFinite(m.height)) return { tool: 'height', height: Math.min(900, Math.max(40, Number(m.height))) }
  if (m.tool === 'send' && typeof m.name === 'string' && COMMAND.test(m.name)) {
    const data = m.data && typeof m.data === 'object' && !Array.isArray(m.data) ? (m.data as Record<string, unknown>) : {}
    return JSON.stringify(data).length <= 4000 ? { tool: 'send', name: m.name, data } : null
  }
  return null
}
