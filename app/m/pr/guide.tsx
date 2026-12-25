"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";

import { CopyBtn } from "@/app/board/copy";
import { useBranchSuggest } from "@/app/m/branches/branch-suggest";
import {
  type PrGuideView,
  listBranchesAction,
  prGuideAction,
  togglePrCheckAction,
} from "@/app/m/pr/actions";
import {
  type ComposedPr,
  carryoverForAction,
  composePrAction,
  writePrAction,
} from "@/app/m/code-review/actions";
import { BTN, BTN_PRI, BranchPicker, CARD, CopyButton, INPUT, SLABEL } from "@/app/m/code-review/ui";
import {
  type CheckItem,
  type CheckState,
  INTEGRATION,
  SECTION_TITLES,
  checklistProgress,
} from "@/lib/modules/pr/checklist";
import { cleanSummary, isBugType, suggestPrBody } from "@/lib/modules/pr/suggest";
import { prEvidenceAction } from "@/app/m/coding/actions";

/** Repo khai ở Code review: id ở đó ↔ tên GitHub — để soạn PR theo quy tắc (đọc clone dưới máy). */
export interface RepoPresetLite {
  id: string;
  github: string;
}

/** Một dòng trong danh sách: một PR đã có, hoặc một PR nên tạo. */
export interface PrEntry {
  /** Card của module Nhánh; vắng khi nhập tay. */
  cardId?: number;
  issueKey: string;
  title: string;
  repo: string;
  /** Nhánh của việc. */
  branch: string;
  /** Nhánh đích. */
  base: string;
  /** Các đích có thể của nhánh này (thang môi trường của card) — để đổi đích khi chưa có PR. */
  bases: string[];
  pr: { number: number; url: string; state: string } | null;
  updatedAt?: number;
}

/** PR đang xem: nhánh của việc → đích. */
interface Target {
  cardId?: number;
  repo: string;
  branch: string;
  base: string;
}

const MARK: Record<CheckState, { glyph: string; cls: string; title: string }> = {
  ok: { glyph: "✓", cls: "text-good", title: "App đã kiểm: đạt" },
  fail: { glyph: "✗", cls: "text-crit", title: "App đã kiểm: chưa đạt" },
  warn: { glyph: "!", cls: "text-warn", title: "App đã kiểm: đạt nhưng cần lưu ý" },
  wait: { glyph: "…", cls: "text-ink-3", title: "Chưa kiểm được — cần PR, hoặc đang chạy" },
  unknown: { glyph: "?", cls: "text-ink-3", title: "Chưa đủ dữ liệu để kiểm" },
};

const ROUTE_LABEL: Record<PrGuideView["route"], string> = {
  integration: "PR làm việc vào môi trường tích hợp",
  parent: "PR task con vào nhánh cha",
  hotfix: "Hotfix đi thẳng vào staging",
  env: "PR môi trường (Tech Lead)",
};

const idOf = (e: Pick<PrEntry, "repo" | "branch" | "base">) => `${e.repo}|${e.branch}|${e.base}`;
/** Bỏ tiền tố team — giống nhau ở mọi nhánh, chỉ chiếm chỗ. */
const short = (b: string) => b.replace(/^(ctalk|hir)\//, "");

/** Ô nhập của thanh `base ← compare`. */
interface Form {
  repo: string;
  base: string;
  head: string;
}

/**
 * Module "Git & PR", hai cột:
 *   - trái: danh sách PR đang mở / nhánh chưa có PR (đọc từ card của module
 *     Nhánh) — bấm một dòng là điền vào thanh chọn nhánh; dưới nó là gợi ý tên
 *     nhánh từ ticket Jira. Đứng yên khi cuộn;
 *   - phải: soạn PR như «Soạn PR» của Code review (repo · head · base · ngôn
 *     ngữ, Claude viết, tiêu đề, mô tả, quy tắc, conflict) cộng gợi ý của
 *     module này (tiêu đề theo Jira / commit, mục đã chốt, squash) và checklist. PR đang xem nằm trên URL để link từ card mở
 * thẳng đúng PR. App không tạo PR — chỉ là checklist để soát.
 */
export function PrGuide({
  open,
  todo,
  repos,
  initial,
  back,
  freshDays,
  presets,
}: {
  open: PrEntry[];
  todo: PrEntry[];
  repos: string[];
  initial: PrEntry | null;
  /** Mở từ module Coding: đường quay lại task / việc đó. */
  back: { href: string; label: string } | null;
  freshDays: number;
  presets: RepoPresetLite[];
}) {
  const [lang, setLang] = useState<"vi" | "en">("vi");
  useEffect(() => {
    try {
      const v = localStorage.getItem("cr:pr-lang");
      if (v === "vi" || v === "en") setLang(v);
    } catch {}
  }, []);
  /** «Soạn lại» cùng cặp nhánh: đọc lại từ đầu. */
  const [nonce, setNonce] = useState(0);
  const [form, setForm] = useState<Form>({
    repo: initial?.repo ?? repos[0] ?? "",
    base: initial?.base ?? "ctalk/develop",
    head: initial?.branch ?? "",
  });
  const [sel, setSel] = useState<Target | null>(
    initial ? { cardId: initial.cardId, repo: initial.repo, branch: initial.branch, base: initial.base } : null,
  );

  const select = useCallback((t: Target) => {
    setSel(t);
    setForm({ repo: t.repo, base: t.base, head: t.branch });
    const qs = t.cardId
      ? new URLSearchParams({ card: String(t.cardId), repo: t.repo, base: t.base })
      : new URLSearchParams({ repo: t.repo, head: t.branch, base: t.base });
    // Đổi PR đang xem vẫn giữ đường quay lại, kể cả khi tải lại trang.
    if (back) qs.set("from", back.href);
    window.history.replaceState(null, "", `/m/pr?${qs}`);
  }, [back]);

  /** Thanh chọn nhánh xác nhận một cặp — nhánh có card thì gắn card đó (mã task, summary Jira). */
  const commit = (f: Form) => {
    const repo = f.repo.trim();
    const base = f.base.trim();
    const head = f.head.trim();
    if (!repo || !base || !head || base === head) return;
    const card = [...open, ...todo].find((e) => e.repo === repo && e.branch === head && e.cardId);
    if (sel && idOf(sel) === idOf({ repo, branch: head, base })) setNonce((n) => n + 1);
    select({ cardId: card?.cardId, repo, branch: head, base });
  };

  return (
    <div data-wide className="mx-auto flex max-w-[1440px] flex-col gap-4">
      <header>
        {back && (
          <Link href={back.href} className={BTN + " mb-3 inline-flex"}>
            ← {back.label}
          </Link>
        )}
        <div className="font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3">Module</div>
        <h1 className="text-xl font-semibold tracking-tight">⇄ Git &amp; PR</h1>
        <p className="mt-1 max-w-prose text-[12.5px] text-ink-3">
          Đặt tên nhánh, soát PR theo “Git &amp; Task Management Rules”. App không tạo hay sửa PR — bạn tự làm trên
          GitHub.
        </p>
      </header>

      <div className="grid items-start gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <aside className="flex flex-col gap-3 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
          <PrList open={open} todo={todo} freshDays={freshDays} selected={sel} onPick={select} />
          <BranchNameSuggest />
        </aside>

        <main className="flex min-w-0 flex-col gap-3">
          <PickCard
            repos={repos}
            form={form}
            onChange={setForm}
            onCommit={commit}
            lang={lang}
            onLang={(v) => {
              setLang(v);
              try {
                localStorage.setItem("cr:pr-lang", v);
              } catch {}
            }}
            composed={Boolean(sel)}
          />
          {sel ? (
            <Composer
              key={`${idOf(sel)}|${lang}|${nonce}`}
              target={sel}
              preset={presets.find((p) => p.github.toLowerCase() === sel.repo.toLowerCase()) ?? null}
              lang={lang}
            />
          ) : (
            <p className={CARD + " text-center text-[12.5px] text-ink-3"}>
              Chọn một PR ở cột trái, hoặc chọn repo, nhánh nguồn và nhánh đích rồi bấm «Soạn PR» — app soạn tiêu đề,
              label, mô tả theo quy tắc và những gì cần tự soát.
            </p>
          )}
        </main>

      </div>
    </div>
  );
}

/** Cột trái: PR đang mở và nhánh chưa có PR, mỗi cái một dòng gọn. */
function PrList({
  open,
  todo,
  freshDays,
  selected,
  onPick,
}: {
  open: PrEntry[];
  todo: PrEntry[];
  freshDays: number;
  selected: Target | null;
  onPick: (t: Target) => void;
}) {
  const [q, setQ] = useState("");
  const match = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (e: PrEntry) =>
      !needle ||
      [e.issueKey, e.title, e.branch, e.base, e.pr ? `#${e.pr.number}` : ""].some((t) =>
        t.toLowerCase().includes(needle),
      );
  }, [q]);
  const selId = selected ? idOf(selected) : "";

  const group = (title: string, hint: string, list: PrEntry[]) => {
    const rows = list.filter(match);
    return (
      <section className="flex flex-col gap-0.5">
        <h2 className="px-1 pb-1 font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3" title={hint}>
          {title} · {rows.length}
        </h2>
        {rows.length === 0 ? (
          <p className="px-1 text-[12px] text-ink-3">Không có.</p>
        ) : (
          rows.map((e) => (
            <button
              key={idOf(e)}
              type="button"
              onClick={() => onPick({ cardId: e.cardId, repo: e.repo, branch: e.branch, base: e.base })}
              title={`${e.repo}\n${e.branch} → ${e.base}`}
              className={
                "flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] " +
                (selId === idOf(e) ? "bg-accent-soft" : "hover:bg-surface-2")
              }
            >
              <span
                className={
                  "mt-px shrink-0 rounded-[4px] border px-1 font-mono text-[10.5px] font-semibold " +
                  (e.pr ? "border-accent text-accent-ink" : "border-dashed border-line-strong text-ink-3")
                }
              >
                {e.pr ? `#${e.pr.number}` : "mới"}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                {/* Tiêu đề tối đa 2 dòng; bỏ thẻ [CTALK][iOS Lite] — chiếm chỗ mà dòng nào cũng có. */}
                <span className="line-clamp-2">
                  {e.issueKey && <b className="font-semibold">{e.issueKey} </b>}
                  {cleanSummary(e.title) || short(e.branch)}
                </span>
                {/* Cùng một task có thể có nhánh ở hai repo — tên repo phân biệt hai dòng. */}
                <span className="truncate font-mono text-[11px] text-ink-3">
                  {e.repo.split("/").pop()} · {short(e.branch)} → {short(e.base)}
                </span>
              </span>
            </button>
          ))
        )}
      </section>
    );
  };

  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-line bg-surface p-2.5">
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Tìm mã task, nhánh, #PR…"
        className="w-full rounded-md border border-line-strong bg-ground px-2 py-1 text-[12.5px]"
      />
      {group("PR đang mở", "", open)}
      {group("Chưa có PR", `nhánh có commit trong ${freshDays} ngày qua`, todo)}
      <p className="px-1 text-[11px] text-ink-3">Bấm một dòng là điền vào thanh base ← compare.</p>
    </div>
  );
}

/**
 * Gợi ý tên nhánh từ một ticket Jira (mục 1): loại nhánh theo issue type —
 * Story/Epic → feature, Bug → bugfix (+ hotfix), Improve/Task → task; sub-task
 * và việc thuộc FR thì thêm nhánh task. Bấm tên là copy.
 */
function BranchNameSuggest() {
  const [raw, setRaw] = useState("");
  // Dán cả link Jira cũng được — lấy mã đầu tiên trong đó.
  const key = raw.toUpperCase().match(/[A-Z][A-Z0-9]+-\d+/)?.[0] ?? "";
  const [copied, setCopied] = useState("");
  const suggest = useBranchSuggest(key, (name) => {
    void navigator.clipboard.writeText(name);
    setCopied(name);
  }, "copy");

  return (
    <section className="flex flex-col gap-2 rounded-[10px] border border-line bg-surface p-2.5">
      <h2 className="px-1 font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3">Gợi ý tên nhánh</h2>
      <div className="flex items-center gap-1.5">
        <input
          value={raw}
          onChange={(ev) => {
            setRaw(ev.target.value);
            setCopied("");
          }}
          placeholder="Mã Jira hoặc link"
          className="min-w-0 flex-1 rounded-md border border-line-strong bg-ground px-2 py-1 font-mono text-[12.5px]"
        />
        {suggest.button}
      </div>
      {suggest.panel}
      {copied && (
        <p className="break-all text-[11.5px] text-good">
          Đã copy <code className="font-mono">{copied}</code>
        </p>
      )}
    </section>
  );
}

/**
 * Chọn cặp nhánh như màn «Soạn PR» của Code review: repo · nhánh nguồn (head)
 * · nhánh đích (base) · ngôn ngữ mô tả. Danh sách nhánh đọc từ GitHub (chỉ
 * đọc), mới đẩy trước. Chọn đúng một nhánh trong danh sách là soạn luôn.
 */
function PickCard({
  repos,
  form,
  onChange,
  onCommit,
  lang,
  onLang,
  composed,
}: {
  repos: string[];
  form: Form;
  onChange: (f: Form) => void;
  onCommit: (f: Form) => void;
  lang: "vi" | "en";
  onLang: (v: "vi" | "en") => void;
  composed: boolean;
}) {
  const [branches, setBranches] = useState<string[]>([]);
  const [listErr, setListErr] = useState("");
  const [loading, startLoad] = useTransition();

  useEffect(() => {
    if (!form.repo) return;
    setListErr("");
    startLoad(async () => {
      const res = await listBranchesAction(form.repo);
      if (res.ok && res.branches) setBranches(res.branches);
      else {
        setBranches([]);
        setListErr(res.message);
      }
    });
  }, [form.repo]);

  const known = useMemo(() => new Set(branches), [branches]);
  const set = (patch: Partial<Form>) => {
    const next = { ...form, ...patch };
    onChange(next);
    const v = (patch.base ?? patch.head ?? "").trim();
    if (v && known.has(v) && next.head.trim() && next.base.trim()) onCommit(next);
  };
  const same = form.base.trim() !== "" && form.base.trim() === form.head.trim();

  return (
    <div className={CARD + " flex flex-col gap-2 !py-3"}>
      {/* Một hàng như thanh compare của GitHub: repo · base ← compare · ngôn ngữ · Soạn. */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[16px] text-ink-3" aria-hidden title="So sánh nhánh">
          ⇄
        </span>
        <select
          value={form.repo}
          onChange={(ev) => set({ repo: ev.target.value })}
          title={form.repo}
          aria-label="Repo"
          className={INPUT + " !w-[150px] shrink-0 truncate font-mono text-[12.5px]"}
        >
          {repos.map((r) => (
            <option key={r} value={r}>
              {/* Bỏ owner — cùng một org cho mọi repo. */}
              {r.split("/").pop()}
            </option>
          ))}
        </select>
        <div className="min-w-[220px] flex-1">
          <BranchPicker prefix="base:" value={form.base} onChange={(v) => set({ base: v })} options={branches} loading={loading} ariaLabel="Merge vào (base)" placeholder="ctalk/develop · develop · staging" />
        </div>
        <span className="shrink-0 text-[15px] text-ink-3" aria-hidden title="compare merge vào base">
          ←
        </span>
        <div className="min-w-[220px] flex-[1.2]">
          <BranchPicker prefix="compare:" value={form.head} onChange={(v) => set({ head: v })} options={branches} loading={loading} ariaLabel="Nhánh nguồn (compare)" placeholder="nhánh của bạn, vd VT-245" />
        </div>
        <select
          value={lang}
          onChange={(e) => onLang(e.target.value as "vi" | "en")}
          aria-label="Ngôn ngữ mô tả"
          title="Ngôn ngữ mô tả PR"
          className={INPUT + " !w-[118px] shrink-0 text-[12.5px]"}
        >
          <option value="vi">Tiếng Việt</option>
          <option value="en">Tiếng Anh</option>
        </select>
        <button type="button" className={BTN_PRI + " shrink-0"} disabled={!form.base.trim() || !form.head.trim() || same} onClick={() => onCommit(form)}>
          {composed ? "Soạn lại" : "Soạn PR"}
        </button>
      </div>
      {listErr && <p className="text-[12px] text-crit">{listErr}</p>}
      {same && <p className="text-[12px] text-warn">Nhánh nguồn trùng nhánh đích.</p>}
      <p className="text-[11.5px] text-ink-3">
        Theo{" "}
        <a href="https://ossworks.atlassian.net/wiki/x/FQzpGg" target="_blank" rel="noreferrer" className="text-accent-ink hover:underline">
          Git &amp; Task Management Rules ↗
        </a>
        . Copilot review ngay lúc PR được tạo, nên mô tả phải đủ từ đầu. App chỉ đọc GitHub / Jira / repo — bạn tự bấm Create trên GitHub.
      </p>
    </div>
  );
}

const seg = (ref: string) => ref.split("/").map(encodeURIComponent).join("/");
/** GitHub điền tiêu đề, mô tả, label của PR mới từ query; người dùng vẫn tự bấm Create. */
const compareUrl = (repo: string, base: string, head: string, title: string, body: string, label = "") =>
  `https://github.com/${repo}/compare/${seg(base)}...${seg(head)}?expand=1&title=${encodeURIComponent(title)}${body ? `&body=${encodeURIComponent(body)}` : ""}${label ? `&labels=${encodeURIComponent(label)}` : ""}`;
/** Trình duyệt và GitHub cắt URL quá dài; dài hơn thì copy mô tả để dán. */
const URL_MAX = 7000;

const KIND_LABEL: Record<ComposedPr["plan"]["kind"], string> = {
  work: "PR làm việc → ctalk/develop",
  subtask: "Task con → nhánh cha",
  hotfix: "Hotfix",
  resolve: "Nhánh resolve conflict",
  env: "PR môi trường",
};

/**
 * Soạn một PR, bố cục như «Soạn PR» của Code review: khung soạn (Claude viết,
 * tiêu đề, mô tả, mục đã chốt, mẫu PR của repo, mở trang tạo PR) bên trái,
 * quy tắc · conflict · cần xem lại · đã chốt ở PR trước bên phải. Thêm của
 * module này: tiêu đề theo Jira (FR / task bug) hoặc theo commit, label, mục
 * đã chốt từ review của nhánh, commit squash, PR đã mở, checklist soát PR.
 * Gắn `key` theo cặp nhánh + ngôn ngữ để đổi là soạn lại từ đầu.
 */
interface Shot {
  screen: string;
  file: string;
  label: string;
  url: string;
}

const SHOT_HEADS = ["## Ảnh chụp", "## Screenshots"];
const SHOT_EMPTY = /^\s*(<!--[^>]*-->\s*)?$/;

/**
 * Mục ảnh của mô tả: một dòng cho mỗi ảnh (màn — trạng thái) với chỗ dán ảnh. Chỉ điền khi mục còn trống
 * (hoặc khi bấm điền lại — `force`); mô tả không có mục ảnh thì thêm vào cuối.
 */
function withShotSlots(body: string, shots: Shot[], force = false): string {
  const lines = shots.map((s) => `**${s.screen} — ${s.label}**\n<!-- dán ảnh ${s.file} vào đây -->\n`).join("\n");
  const head = SHOT_HEADS.find((h) => body.includes(h));
  if (!head) return `${body.trimEnd()}\n\n## Ảnh chụp\n${lines}`;
  const at = body.indexOf(head) + head.length;
  const next = body.slice(at).search(/\n## /);
  const end = next < 0 ? body.length : at + next;
  if (!force && !SHOT_EMPTY.test(body.slice(at, end))) return body;
  return `${body.slice(0, at)}\n${lines}${body.slice(end)}`;
}

/** Ảnh lên clipboard dạng PNG (clipboard chỉ nhận PNG) — dán thẳng vào ô mô tả trên GitHub, GitHub tự tải lên. */
async function copyImage(url: string): Promise<void> {
  const blob = await (await fetch(url)).blob();
  const png =
    blob.type === "image/png"
      ? blob
      : await (async () => {
          const bmp = await createImageBitmap(blob);
          const c = document.createElement("canvas");
          c.width = bmp.width;
          c.height = bmp.height;
          c.getContext("2d")!.drawImage(bmp, 0, 0);
          return await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("png"))), "image/png"));
        })();
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

/** Ảnh chụp màn hình làm bằng chứng cho PR UI, theo màn: copy từng ảnh rồi dán vào đúng dòng trên GitHub. */
function Evidence({ shots, onSlots }: { shots: Shot[]; onSlots: () => void }) {
  const [copied, setCopied] = useState("");
  const [err, setErr] = useState("");
  const screens = [...new Set(shots.map((s) => s.screen))];
  const copy = (s: Shot) =>
    void copyImage(s.url).then(
      () => (setCopied(s.file), setErr("")),
      (e: unknown) => setErr(`Không copy được ảnh: ${e instanceof Error ? e.message : String(e)}`),
    );
  return (
    <section aria-label="Ảnh chụp màn hình" className="flex flex-col gap-2 rounded-md border border-line px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-semibold">Ảnh chụp màn hình · {shots.length}</span>
        <span className="text-[12px] text-ink-3">ảnh chốt của task Code UI mockup — bằng chứng cho PR UI</span>
        <button type="button" className={BTN + " ml-auto !py-0.5 text-[12px]"} onClick={onSlots}>
          Điền lại mục ảnh
        </button>
      </div>
      <p className="text-[12px] text-ink-2">
        Mô tả đã có một dòng cho mỗi ảnh. Trên GitHub: bấm <b>Copy ảnh</b> ở đây, đặt con trỏ vào dòng <code className="font-mono">{"<!-- dán ảnh … -->"}</code> tương ứng rồi
        <kbd className="mx-1 rounded border border-line px-1 font-mono text-[11px]">⌘V</kbd>— GitHub tự tải ảnh lên.
      </p>
      {err && <p className="text-[12px] text-crit">{err}</p>}
      {screens.map((screen) => (
        <div key={screen} className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-medium">{screen}</span>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2">
            {shots
              .filter((s) => s.screen === screen)
              .map((s) => (
                <figure key={s.file} className="flex flex-col gap-1">
                  <a href={s.url} target="_blank" rel="noreferrer" title="Mở ảnh cỡ thật">
                    <img src={s.url} alt={s.label} className="h-[180px] w-full rounded-md border border-line bg-white object-contain" />
                  </a>
                  <figcaption className="line-clamp-2 text-[11.5px] leading-snug text-ink-2" title={s.file}>
                    {s.label}
                  </figcaption>
                  <button type="button" className={BTN + " !py-0.5 text-[11.5px]"} onClick={() => copy(s)}>
                    {copied === s.file ? "✓ Đã copy" : "Copy ảnh"}
                  </button>
                </figure>
              ))}
          </div>
        </div>
      ))}
    </section>
  );
}

function Composer({ target, preset, lang }: { target: Target; preset: RepoPresetLite | null; lang: "vi" | "en" }) {
  const [view, setView] = useState<PrGuideView | null>(null);
  const [viewErr, setViewErr] = useState("");
  const [pr, setPr] = useState<ComposedPr | null>(null);
  const [prMsg, setPrMsg] = useState("");
  const [ready, setReady] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [carry, setCarry] = useState("");
  const [withTemplate, setWithTemplate] = useState(true);
  /** Nguồn tiêu đề khi có cả hai: Jira hay commit. */
  const [byCommit, setByCommit] = useState(false);
  const [writing, setWriting] = useState(false);
  const [writeMsg, setWriteMsg] = useState("");
  const [undo, setUndo] = useState<{ title: string; body: string } | null>(null);
  const [prev, setPrev] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, start] = useTransition();
  const [draftPr, setDraftPr] = useState(false);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("draft") === "1") setDraftPr(true);
  }, []);
  /** Ảnh chụp làm bằng chứng cho PR UI: ảnh chốt của task Code UI mockup trên nhánh này (module Coding). */
  const [shots, setShots] = useState<Shot[]>([]);
  useEffect(() => {
    let live = true;
    void prEvidenceAction(target.repo, target.branch)
      .then((r) => live && setShots(r.items ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [target.repo, target.branch]);
  // Mô tả còn để trống chỗ ảnh: điền sẵn một dòng cho mỗi ảnh để dán vào trên GitHub.
  useEffect(() => {
    if (ready && shots.length) setBody((b) => withShotSlots(b, shots));
  }, [ready, shots]);

  const input = { repoId: preset?.id ?? "", head: target.branch, base: target.base, lang };

  // Hai nguồn đọc song song: checklist / gợi ý của module này (GitHub + Jira), và khung soạn theo quy tắc
  // (clone dưới máy — chỉ khi repo có khai ở Code review).
  useEffect(() => {
    let live = true;
    void Promise.all([
      prGuideAction(target).catch((e: unknown) => ({ ok: false as const, message: String(e), view: undefined })),
      preset
        ? composePrAction(input).catch((e: unknown) => ({ ok: false as const, message: String(e), pr: undefined }))
        : Promise.resolve({ ok: false as const, message: "Repo này chưa khai ở Code review (Cấu hình) — chưa soạn được khung mô tả theo quy tắc, chưa đo kích thước / conflict dưới máy.", pr: undefined }),
    ]).then(([g, c]) => {
      if (!live) return;
      const v = g.ok && g.view ? g.view : null;
      setView(v);
      setViewErr(v ? "" : g.message);
      const p = c.ok && c.pr ? c.pr : null;
      setPr(p);
      setPrMsg(p ? "" : c.message);
      const commit = Boolean(v?.byCommit) && Boolean(v?.preferCommit);
      setByCommit(commit);
      setTitle((commit && v?.byCommit ? v.byCommit.title : v?.suggestedTitle) || p?.title || "");
      setBody(p?.body || (v?.body ? suggestPrBody(v.body) : ""));
      // Điểm đã trao đổi ở review của nhánh này và PR trước: dán cuối mô tả để Copilot không nêu lại.
      setCarry(v?.body?.settled ?? "");
      setReady(true);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const reload = () =>
    start(async () => {
      const g = await prGuideAction(target);
      if (g.ok && g.view) setView(g.view);
      else setViewErr(g.message);
    });

  const write = async () => {
    setWriting(true);
    setWriteMsg("");
    const r = await writePrAction(input);
    setWriting(false);
    if (!r.ok || !r.title || !r.body) {
      setWriteMsg(r.message);
      return;
    }
    setUndo({ title, body });
    setTitle(r.title);
    setBody(r.body);
    setWriteMsg(`Claude đã viết lại${r.cost ? ` · ~$${r.cost.toFixed(2)}` : ""} — đọc lại và sửa nếu cần.`);
  };

  /** "Đã review ở PR trước" của một hay nhiều PR, nối dưới mô tả. */
  const addCarry = (numbers: number[]) =>
    start(async () => {
      const parts: string[] = [];
      const errors: string[] = [];
      for (const n of numbers) {
        const r = await carryoverForAction({ repoId: input.repoId, prevNumber: n, base: target.base, lang });
        if (r.ok && r.markdown) parts.push(r.markdown.replace(/^## (.+)$/m, (_, h) => `## ${h} (#${n})`));
        else errors.push(`#${n}: ${r.message}`);
      }
      setCarry((c) => [c, ...parts].filter(Boolean).join("\n\n"));
      setMsg(errors.length ? `Không lấy được: ${errors.join(" · ")}` : parts.length ? `Đã thêm ${parts.length} phần "đã chốt".` : "");
    });

  function toggle(item: CheckItem) {
    if (!view) return;
    const done = !view.ticked.includes(item.id);
    // Lạc quan: đổi ngay, server trả về danh sách thật thì lấy theo đó.
    setView({ ...view, ticked: done ? [...view.ticked, item.id] : view.ticked.filter((t) => t !== item.id) });
    start(async () => {
      const res = await togglePrCheckAction({ repo: view.repo, head: view.head, base: view.base, item: item.id, done });
      if (res.ok && res.ticked) setView((v) => (v ? { ...v, ticked: res.ticked! } : v));
      else setViewErr(res.message);
    });
  }

  if (!ready) return <div className={CARD + " text-[13px] text-ink-3"}>Đang đọc commit, PR từ GitHub và Jira…</div>;
  if (!view && !pr)
    return (
      <div className={CARD + " flex flex-col gap-1 text-[13px]"}>
        <p className="text-crit">{viewErr || prMsg}</p>
        {viewErr && prMsg && <p className="text-ink-3">{prMsg}</p>}
      </div>
    );

  const label = pr?.plan.label || view?.label.label || "";
  const full = [body, carry, withTemplate && pr?.template ? `---\n\n${pr.template}` : ""].filter(Boolean).join("\n\n");
  const openPr = view?.pr && view.pr.state === "OPEN" ? view.pr : null;
  const url = openPr ? "" : compareUrl(target.repo, target.base, target.branch, title, full, label);
  // Chữ Việt dài gấp 6–9 lần sau khi mã hoá URL: mô tả dài thì mở trang với tiêu đề + label, mô tả copy sẵn để dán.
  const short = openPr ? "" : compareUrl(target.repo, target.base, target.branch, title, "", label);
  const fits = Boolean(url) && url.length <= URL_MAX;
  const squash = view?.squashMessage && byCommit && view.byCommit?.squash ? view.byCommit.squash : view?.squashMessage;
  const sizeCls =
    pr?.size?.level === "Quá lớn" ? "text-crit" : pr?.size?.level === "Lớn" ? "text-warn" : pr?.size?.level === "Không áp dụng" ? "text-ink-2" : "text-good";
  const ticked = new Set(view?.ticked ?? []);
  const prog = view ? checklistProgress(view.items, ticked) : null;
  const sections = (["before", "open", "merge", "after"] as const).filter((s) => view?.items.some((i) => i.section === s));

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className={CARD + " flex flex-col gap-3"}>
          {/* Cặp nhánh này đang ở đâu trên GitHub. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-ink-2">
            <span className="min-w-0 flex-1">
              {view ? (view.direct ? "Nhánh làm việc PR thẳng vào môi trường" : ROUTE_LABEL[view.route]) : pr ? KIND_LABEL[pr.plan.kind] : ""}
            </span>
            {view?.pr ? (
              <a href={view.pr.url} target="_blank" rel="noreferrer" className="rounded-md border border-line-strong px-2 py-0.5 font-mono text-[12px] hover:bg-surface-2">
                PR #{view.pr.number} · {view.pr.state.toLowerCase()} ↗
              </a>
            ) : (
              <span className="rounded-md border border-dashed border-line-strong px-2 py-0.5 text-[12px] text-ink-3">
                chưa có PR
                {view?.earlier && (
                  <>
                    {" · trước: "}
                    <a href={view.earlier.url} target="_blank" rel="noreferrer" className="font-mono underline hover:text-ink" title="PR này đã đóng / merge, nhánh có commit mới sau đó">
                      #{view.earlier.number} {view.earlier.state.toLowerCase()} ↗
                    </a>
                  </>
                )}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-md border border-accent/40 bg-accent-soft/40 px-3 py-2.5">
            <div className="min-w-0 flex-1 text-[12.5px]">
              <div className="font-medium text-ink">Nhờ Claude viết tiêu đề và mô tả</div>
              <div className="text-[11.5px] text-ink-3">
                Đọc commit, diff và ticket rồi điền khung theo quy tắc. Các mục không suy ra được từ code (ảnh chụp, nguyên nhân lỗi…) để lại cho bạn.
              </div>
            </div>
            <span className="text-[12px] text-ink-3">{lang === "en" ? "Tiếng Anh" : "Tiếng Việt"}</span>
            <button type="button" className={BTN_PRI + " inline-flex items-center gap-1.5"} disabled={writing || busy || !preset} title={preset ? "" : "Repo chưa khai ở Code review"} onClick={() => void write()}>
              {writing && <span className="size-3 animate-spin rounded-full border-2 border-white border-t-transparent" />}
              {writing ? "Claude đang đọc diff và viết…" : undo ? "Viết lại" : "Claude viết"}
            </button>
            {undo && !writing && (
              <button
                type="button"
                className={BTN}
                onClick={() => {
                  setTitle(undo.title);
                  setBody(undo.body);
                  setUndo(null);
                  setWriteMsg("Đã trả lại bản trước.");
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
            <input value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT + " text-[13.5px] font-medium"} />
          </label>
          {view && (
            <div className="-mt-1.5 flex flex-col gap-0.5 text-[11px] text-ink-3">
              {view.byCommit && (
                <span className="flex items-center gap-1">
                  <span>Lấy tiêu đề theo</span>
                  {([false, true] as const).map((c) => (
                    <button
                      key={String(c)}
                      type="button"
                      onClick={() => {
                        setByCommit(c);
                        setTitle(c && view.byCommit ? view.byCommit.title : view.suggestedTitle);
                      }}
                      className={"rounded border px-1.5 " + (c === byCommit ? "border-line-strong bg-surface font-semibold text-ink" : "border-line text-ink-3 hover:bg-surface")}
                    >
                      {c ? "Commit" : "Jira"}
                    </button>
                  ))}
                </span>
              )}
              <span title={`Mẫu: ${view.titleSample}`}>
                {byCommit ? (
                  "từ commit của nhánh — sửa lại cho gọn nếu cần"
                ) : view.titleFromBug ? (
                  <>
                    từ task bug{" "}
                    <a href={view.titleFromBug.url} target="_blank" rel="noreferrer" className="underline hover:text-ink-2">
                      {view.titleFromBug.key}
                    </a>{" "}
                    — PR sửa lỗi lấy tên task, không lấy FR
                  </>
                ) : view.feature ? (
                  <>
                    từ FR{" "}
                    <a href={view.feature.url} target="_blank" rel="noreferrer" className="underline hover:text-ink-2">
                      {view.feature.key}
                    </a>{" "}
                    trên Jira
                  </>
                ) : (
                  "từ summary task — không tìm thấy FR (Epic)"
                )}
              </span>
              {view.issues.some((i) => i.type) && (
                <span className="flex flex-wrap gap-x-2">
                  {view.issues.map((i) => (
                    <span key={i.key}>
                      <a href={i.url} target="_blank" rel="noreferrer" className="font-mono hover:underline">
                        {i.key}
                      </a>
                      {i.type && <span className={isBugType(i.type) ? "ml-1 rounded bg-crit-soft px-1 text-crit" : "ml-1"}>· {i.type}</span>}
                    </span>
                  ))}
                </span>
              )}
            </div>
          )}

          <label className="flex flex-col gap-1 text-[12px] text-ink-2">
            Mô tả — điền các chỗ <code className="font-mono">{"<!-- … -->"}</code>
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={Math.min(24, body.split("\n").length + 2)} className={INPUT + " font-mono text-[12px] leading-relaxed"} />
          </label>
          {shots.length > 0 && <Evidence shots={shots} onSlots={() => setBody((b) => withShotSlots(b, shots, true))} />}
          {carry && (
            <label className="flex flex-col gap-1 text-[12px] text-ink-2">
              Đã chốt (review của nhánh này và PR trước) — nối cuối mô tả
              <textarea value={carry} onChange={(e) => setCarry(e.target.value)} rows={Math.min(16, carry.split("\n").length + 2)} className={INPUT + " font-mono text-[12px] leading-relaxed"} />
            </label>
          )}
          {pr?.template && (
            <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
              <input type="checkbox" checked={withTemplate} onChange={(e) => setWithTemplate(e.target.checked)} />
              Kèm mẫu PR của repo (checklist) ở cuối — GitHub không tự thêm mẫu khi mô tả đã điền sẵn
            </label>
          )}
          {draftPr && (
            <div className="rounded-md border border-accent/40 bg-accent-soft px-3 py-1.5 text-[12.5px]">
              Tạo PR dạng <b>Draft</b>: trên trang GitHub bấm mũi tên cạnh nút «Create pull request» → chọn <b>«Create draft pull request»</b>.
            </div>
          )}
          {squash && (
            <details className="group rounded-md bg-surface-2 px-3 py-2">
              <summary className="flex cursor-pointer list-none items-center gap-2 text-[12px] font-semibold text-ink-2">
                <span className="text-ink-3 group-open:rotate-90">▸</span>
                <span className="flex-1">Commit khi Squash and merge</span>
                <span onClick={(e) => e.preventDefault()}>
                  <CopyBtn text={squash} what="commit message" />
                </span>
              </summary>
              <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-[12px] text-ink-2">{squash}</pre>
              <p className="text-[11px] text-ink-3">Thay nội dung GitHub điền sẵn: dòng đầu vào ô tiêu đề, phần còn lại vào ô mô tả.</p>
            </details>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            {openPr ? (
              <>
                <a href={openPr.url} target="_blank" rel="noreferrer" className={BTN_PRI}>
                  Mở PR #{openPr.number} trên GitHub ↗
                </a>
                <span className="w-full text-[12px] text-ink-2 sm:w-auto">PR đã mở — copy tiêu đề / mô tả rồi sửa trên GitHub.</span>
              </>
            ) : fits ? (
              <a href={url} target="_blank" rel="noreferrer" className={BTN_PRI}>
                Mở trang tạo PR trên GitHub ↗
              </a>
            ) : (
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
            )}
            <CopyButton text={title} label="Copy tiêu đề" />
            <CopyButton text={full} label="Copy mô tả" />
            {carry && <CopyButton text={carry} label="Copy mục đã chốt" />}
          </div>
        </div>

        {view && prog && (
          <section className={CARD + " flex flex-col gap-3 text-[13px]"}>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className={SLABEL + " flex-1"}>Checklist soát PR</h3>
              <span className={"font-mono text-[12px] " + (prog.failing ? "text-crit" : "text-good")}>
                {prog.done}/{prog.total} xong{prog.failing ? ` · ${prog.failing} chưa đạt` : ""}
              </span>
              <button type="button" onClick={reload} disabled={busy} title="Đọc lại từ GitHub" className={BTN + " !py-0.5 text-[12px]"}>
                {busy ? "Đang đọc…" : "↻ Đọc lại"}
              </button>
            </div>
            {viewErr && <p className="text-crit">{viewErr}</p>}
            {sections.map((s) => (
              <section key={s} className="flex flex-col gap-1">
                <h4 className="font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3">{SECTION_TITLES[s]}</h4>
                {view.items
                  .filter((i) => i.section === s)
                  .map((i) => (
                    <Row key={i.id} item={i} ticked={ticked.has(i.id)} onToggle={() => toggle(i)} />
                  ))}
              </section>
            ))}
            <p className="border-t border-line pt-2 text-[11.5px] text-ink-3">
              ✓ ✗ app tự kiểm từ GitHub mỗi lần mở · ô vuông là tick tay, lưu theo PR (repo + nhánh nguồn + đích) · không kiểm số approve. App không tạo hay sửa PR.
            </p>
          </section>
        )}
      </div>

      <aside className="flex flex-col gap-3">
        <section className={CARD + " flex flex-col gap-2 !px-4 !py-3.5 text-[12.5px]"}>
          <h3 className={SLABEL}>Theo quy tắc</h3>
          <div className="grid grid-cols-[88px_minmax(0,1fr)] items-start gap-x-3 gap-y-1.5">
            <span className="text-ink-3">Loại PR</span>
            <span>{pr ? KIND_LABEL[pr.plan.kind] : view ? (view.direct ? "Nhánh làm việc → môi trường" : ROUTE_LABEL[view.route]) : "—"}</span>
            <span className="text-ink-3">Label</span>
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              {label ? (
                <>
                  <code className="rounded bg-surface-2 px-1.5 font-mono text-[11.5px]">{label}</code>
                  <CopyBtn text={label} what="label" />
                </>
              ) : (
                "không gắn"
              )}
              {view?.label.note && <span className="block w-full text-[11.5px] text-ink-3">{view.label.note}</span>}
            </span>
            {pr && (
              <>
                <span className="text-ink-3">Approve</span>
                <span>{pr.plan.approvals}</span>
                <span className="text-ink-3">Cách merge</span>
                <span>{pr.plan.merge}</span>
              </>
            )}
            {pr?.size && (
              <>
                <span className="text-ink-3">Kích thước</span>
                <span>
                  <span className={"font-medium " + sizeCls}>{pr.size.level}</span> · {pr.size.lines} dòng · {pr.size.files} file
                  {pr.size.note && <span className="block text-[11.5px] text-ink-3">{pr.size.note}</span>}
                </span>
              </>
            )}
            {pr && (
              <>
                <span className="text-ink-3">Commit</span>
                <span>{pr.commits}</span>
              </>
            )}
          </div>
          {pr && !pr.size && <p className="text-[11.5px] text-ink-3">Chưa đo được kích thước — clone dưới máy chưa có nhánh này (git fetch ở Code review).</p>}
          {!pr && prMsg && <p className="text-[11.5px] text-ink-3">{prMsg}</p>}
        </section>

        {view?.conflict ? (
          <section className={CARD + " !p-0 pb-3"}>
            <ConflictBox view={view} conflict={view.conflict} />
          </section>
        ) : pr ? (
          <ConflictCard pr={pr} base={target.base} />
        ) : null}
        {!view?.conflict && view?.resolve && (
          <section className={CARD + " !p-0 pb-3"}>
            <ResolveHint key={view.resolve.branch} view={view} plan={view.resolve} />
          </section>
        )}

        {pr && pr.plan.warnings.length > 0 && (
          <section className="flex flex-col gap-1.5 rounded-[10px] border border-warn bg-warn-soft px-4 py-3 text-[12.5px] text-warn">
            <h3 className="font-semibold">Cần xem lại</h3>
            <ul className="flex list-disc flex-col gap-1 pl-4 text-ink-2">
              {pr.plan.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </section>
        )}

        {preset && (
          <section className={CARD + " flex flex-col gap-2 !px-4 !py-3.5 text-[12.5px]"}>
            <h3 className={SLABEL}>Đã chốt ở PR trước</h3>
            <p className="text-[11.5px] text-ink-3">Thêm các thread đã trả lời / resolve của PR trước để Copilot không quét lại.</p>
            {pr && pr.carried.length > 0 && (
              <button type="button" className={BTN + " self-start"} disabled={busy} onClick={() => addCarry(pr.carried.slice(0, 8))}>
                Thêm từ {Math.min(8, pr.carried.length)} PR được đưa lên
              </button>
            )}
            <span className="flex items-center gap-1.5">
              <input value={prev} onChange={(e) => setPrev(e.target.value)} placeholder="số PR, vd 2062" aria-label="Số PR trước đó" className={INPUT + " !w-[140px]"} />
              <button type="button" className={BTN} disabled={busy || !Number(prev.replace(/^#/, ""))} onClick={() => addCarry([Number(prev.replace(/^#/, ""))])}>
                Thêm
              </button>
            </span>
            {msg && <span className="text-[12px] text-ink-2">{msg}</span>}
          </section>
        )}
      </aside>
    </div>
  );
}

/** Conflict dự đoán từ clone dưới máy (khi GitHub chưa báo gì): có thì kèm cách xử lý theo quy tắc. */
function ConflictCard({ pr, base }: { pr: ComposedPr; base: string }) {
  const c = pr.conflicts;
  if (!c)
    return (
      <section className={CARD + " !px-4 !py-3.5 text-[12px] text-ink-3"}>
        <h3 className={SLABEL + " mb-1"}>Conflict</h3>
        Chưa kiểm tra được — clone dưới máy chưa có một trong hai nhánh (git fetch ở Code review).
      </section>
    );
  if (!c.files.length)
    return (
      <section className={CARD + " flex flex-col gap-1 !px-4 !py-3.5 text-[12.5px]"}>
        <h3 className={SLABEL}>Conflict</h3>
        <span className="font-medium text-good">✓ Không thấy conflict với {base}</span>
        {c.maybe.length > 0 && (
          <span className="text-[11.5px] text-ink-3" title={c.maybe.join("\n")}>
            {c.maybe.length} file cả hai bên cùng sửa nhưng ở chỗ khác nhau — git thường tự gộp được.
          </span>
        )}
      </section>
    );
  const r = pr.resolve;
  return (
    <section className="flex flex-col gap-2 rounded-[10px] border border-crit bg-crit-soft px-4 py-3.5 text-[12.5px]">
      <h3 className="font-semibold text-crit">
        Có thể conflict với {base} · {c.files.length} file
      </h3>
      <ul className="flex max-h-[140px] flex-col gap-0.5 overflow-y-auto font-mono text-[11.5px] text-ink-2">
        {c.files.map((f) => (
          <li key={f} className="truncate" title={f}>
            {f}
          </li>
        ))}
      </ul>
      {r?.kind === "branch" ? (
        <div className="flex flex-col gap-2 border-t border-crit/30 pt-2">
          <div className="text-ink-2">Theo quy tắc, tạo nhánh resolve riêng:</div>
          <div className="flex items-center gap-1.5">
            <code className="min-w-0 flex-1 truncate rounded bg-ground px-2 py-1 font-mono text-[12px] text-ink" title={r.branch}>
              {r.branch}
            </code>
            <CopyButton text={r.branch} label="Copy" />
          </div>
          <pre className="overflow-x-auto rounded bg-ground px-2 py-1.5 font-mono text-[11px] leading-relaxed text-ink">{r.commands}</pre>
          <CopyButton text={r.commands} label="Copy lệnh" />
          <p className="text-[11.5px] text-ink-3">{r.note}</p>
        </div>
      ) : (
        r && <p className="border-t border-crit/30 pt-2 text-ink-2">{r.note}</p>
      )}
      <p className="text-[11px] text-ink-3">Dự đoán từ các đoạn code cả hai nhánh cùng sửa — GitHub báo chính xác sau khi PR được tạo.</p>
    </section>
  );
}

/** Tên nhánh resolve và lệnh tạo nó, mỗi thứ một nút copy. */
function ResolveSteps({ plan }: { plan: NonNullable<PrGuideView["resolve"]> }) {
  return (
    <>
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-ink-2">Nhánh resolve</span>
        <code className="min-w-0 flex-1 break-all font-mono font-semibold">{plan.branch}</code>
        <CopyBtn text={plan.branch} what="tên nhánh resolve" />
      </div>
      <div className="flex items-start gap-2">
        <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-[11.5px] text-ink-2">{plan.commands}</pre>
        <CopyBtn text={plan.commands} what="lệnh tạo nhánh resolve" />
      </div>
    </>
  );
}

/**
 * Nút xem trước nhánh resolve khi app chưa thấy conflict — conflict có thể
 * chỉ hiện lúc bấm merge trên GitHub, hoặc app không đo được (không có clone).
 */
function ResolveHint({ view, plan }: { view: PrGuideView; plan: NonNullable<PrGuideView["resolve"]> }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <div className="mx-4 mt-3">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rounded-md border border-line px-2 py-0.5 text-[12px] text-ink-2 hover:bg-surface-2"
        >
          ⑂ Gợi ý nhánh resolve
        </button>
      </div>
    );
  return (
    <div className="mx-4 mt-3 flex flex-col gap-1.5 rounded-md border border-line px-3 py-2.5 text-[12.5px]">
      <div className="flex items-center gap-2">
        <span className="flex-1 font-semibold text-ink-2">
          Nếu conflict với <code className="font-mono">{view.base}</code>
        </span>
        <button type="button" onClick={() => setOpen(false)} className="text-[11px] text-ink-3 hover:text-ink">
          Thu gọn
        </button>
      </div>
      <ResolveSteps plan={plan} />
      <p className="text-[11px] text-ink-3">
        Theo mục 5: tách từ nhánh gốc, merge {view.base} vào nhánh resolve rồi PR nhánh resolve — không merge {view.base} vào
        nhánh gốc. PR resolve giữ tiêu đề và cách merge của nhánh gốc{view.base === INTEGRATION ? ", cả label" : ""}.
      </p>
    </div>
  );
}

/**
 * Conflict với nhánh đích và cách xử lý theo mục 5: nhánh resolve tách từ
 * nhánh gốc, merge nhánh đích vào đó — không merge nhánh đích vào nhánh gốc.
 */
function ConflictBox({
  view,
  conflict,
}: {
  view: PrGuideView;
  conflict: NonNullable<PrGuideView["conflict"]>;
}) {
  const r = conflict.resolve;
  return (
    <div className="mx-4 mt-3 flex flex-col gap-1.5 rounded-md border-l-[3px] border-warn bg-warn-soft px-3 py-2.5 text-[12.5px]">
      <div className="font-semibold text-warn">
        ⚠ Conflict với <code className="font-mono">{view.base}</code>
        <span className="ml-1.5 text-[11px] font-normal text-ink-3">
          {conflict.local ? "· thử merge dưới máy, chưa có PR" : "· GitHub báo trên PR"}
        </span>
      </div>
      {conflict.files.length > 0 && (
        <div className="text-[11.5px] text-ink-2">
          {conflict.files.length} file:{" "}
          <span className="font-mono">
            {conflict.files.slice(0, 8).join(", ")}
            {conflict.files.length > 8 ? ` … (+${conflict.files.length - 8})` : ""}
          </span>
        </div>
      )}
      {r ? (
        <>
          <ResolveSteps plan={r} />
          <p className="text-[11px] text-ink-3">
            Không merge {view.base} vào nhánh gốc. {conflict.local ? "Tạo PR từ nhánh resolve" : "Đóng PR cũ, mở PR mới từ nhánh resolve"}, giữ
            tiêu đề cũ; mô tả ghi {conflict.local ? "" : "link PR cũ, "}các file conflict và cách xử lý.
          </p>
        </>
      ) : (
        <p className="text-[11.5px] text-ink-2">
          {view.route === "parent"
            ? "Task con conflict với nhánh cha: rebase hoặc merge nhánh cha vào task con — không cần nhánh resolve."
            : "PR môi trường: Tech Lead xử lý conflict giữa hai môi trường."}
        </p>
      )}
    </div>
  );
}

function Row({ item, ticked, onToggle }: { item: CheckItem; ticked: boolean; onToggle: () => void }) {
  const detail = item.detail ? (
    <span className="mt-0.5 block whitespace-pre-line break-words text-[12px] text-ink-3">{item.detail}</span>
  ) : null;

  if (item.kind === "manual")
    return (
      <label className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 hover:bg-surface-2">
        <input type="checkbox" checked={ticked} onChange={onToggle} className="mt-[3px] size-[14px] shrink-0" />
        <span className={"min-w-0 " + (ticked ? "text-ink-3 line-through" : "")}>
          {item.text}
          {!ticked && detail}
        </span>
      </label>
    );

  const m = MARK[item.state ?? "unknown"];
  return (
    <div className="flex items-start gap-2.5 rounded-md px-2 py-1.5">
      <span title={m.title} className={"w-[14px] shrink-0 text-center text-[14px] font-bold leading-[1.3] " + m.cls}>
        {m.glyph}
      </span>
      <span className="min-w-0">
        {item.text}
        {detail}
      </span>
    </div>
  );
}
