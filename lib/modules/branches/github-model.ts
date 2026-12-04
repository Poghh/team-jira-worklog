import {
  type CardBuild,
  type CardPr,
  type CardSide,
  type StageConfig,
  cleanupStep,
  envSteps,
  kindMatches,
} from "./model";

/**
 * GitHub side of the branches board — pure types and rules, no `server-only`,
 * so the scanner and the UI that reviews its plan share one definition.
 *
 * The board's weak point is that it only knows what was typed into it. Branch
 * names already exist on GitHub and already carry the Jira key by convention
 * (`task/vtl-560-pin-messages`), so the thing most likely to be forgotten is
 * the thing most easily read from somewhere else.
 */

export interface PullRequest {
  number: number;
  url: string;
  /** GitHub's own vocabulary: OPEN | CLOSED | MERGED. */
  state: string;
  isDraft: boolean;
  /** Branch it is aimed at — what tells "queued for an environment" apart. */
  baseRefName?: string;
}

/**
 * Which of a branch's pull requests to show.
 *
 * A branch here routinely has several: one closed after review, another opened
 * against a different base, a third that actually merged. Taking whichever
 * GitHub returns first is wrong — `associatedPullRequests` does not honour
 * `orderBy`, and it handed back `#341 CLOSED` ahead of `#348 OPEN` on a live
 * branch, so cards showed a rejected PR while the work sat merged.
 *
 * Ranked by what a reader needs: an open request is the live thing, a merge is
 * the outcome, a draft is not ready, a closed one is the least informative.
 * `prefer` wins outright — that is a pull request the user pinned by hand.
 */
const PR_RANK = (pr: PullRequest): number => {
  if (pr.state === "OPEN" && !pr.isDraft) return 4;
  if (pr.state === "MERGED") return 3;
  if (pr.state === "OPEN") return 2;
  return 1;
};

export function pickPr(
  prs: PullRequest[],
  prefer?: number | null,
): PullRequest | null {
  if (!prs.length) return null;
  if (prefer) {
    const hit = prs.find((p) => p.number === prefer);
    if (hit) return hit;
  }
  // Highest number breaks ties: pull requests are numbered in creation order,
  // so the later one is the more recent attempt.
  return [...prs].sort(
    (a, b) => PR_RANK(b) - PR_RANK(a) || b.number - a.number,
  )[0];
}

/** One branch as GitHub reports it. */
export interface RemoteBranch {
  /** `owner/name`. */
  repo: string;
  name: string;
  /** Tip commit time, epoch seconds. */
  committedAt: number;
  /** Tip commit author's login. '' when GitHub cannot map the commit email. */
  login: string;
  email: string;
  /** Every pull request GitHub links to this branch. */
  prs: PullRequest[];
  /** The one worth showing, by {@link pickPr}. */
  pr: PullRequest | null;
  /**
   * What the clone on this machine says, when there is one. Absent means the
   * branch was only ever seen on the server.
   */
  local?: { ahead: number; onlyLocal: boolean; path: string };
}

/**
 * Who counts as me.
 *
 * One box, after two others were removed for not earning their place.
 *
 * A commit email rule went first. It only ever mattered when GitHub could not
 * resolve the author's email to an account, and measured against the 204
 * branches actually being scanned it claimed **nothing**: every branch of the
 * user's carried a `login`, and no branch anywhere carried their email. The 47
 * branches with no `login` all belong to other people committing from machines
 * with an unset `user.email`.
 *
 * A branch-name prefix rule went too: a prefix is a naming habit, not evidence
 * of authorship, and it claimed every branch under `hir/` including the ones
 * somebody else opened.
 *
 * What covers the case both were there for — a branch you pushed whose last
 * commit is not yours — is the event feed, and it covers it with a fact rather
 * than a resemblance.
 */
export interface Identity {
  logins: string[];
}

/** Which rule claimed this branch — shown so the list is auditable. */
export type MineBy = "push" | "login" | null;

/**
 * Whether this branch is the user's, and on what evidence.
 *
 * `pushed` is checked first because it is the only direct answer: it comes from
 * the user's own event feed, so it means "I created or pushed this", not "the
 * last commit happens to carry my name". The author rules stay behind it to
 * cover work older than the feed reaches.
 */
/**
 * Nhánh đích của những PR nằm trên nhánh của người dùng.
 *
 * Luật sở hữu thứ tư, và là luật duy nhất bắt được ca thật này: nhánh
 * `ctalk/feature/VT-2323_…` do người dùng tạo ra, nhưng ba luật kia đều trượt
 * — tác giả commit mới nhất là đồng nghiệp (nhánh chưa có commit riêng nào nên
 * commit ấy là của `master`), feed sự kiện chỉ với tới 21 ngày vì trần 300
 * event của GitHub, và so với `master` nó **+0 commit** nên cả luật "tôi có
 * commit trên nhánh" cũng không nói được gì.
 *
 * Thứ duy nhất còn đúng: có một PR nhắm vào nó, và PR ấy nằm trên nhánh của
 * người dùng. Dữ liệu đã nằm sẵn trong `baseRefName`.
 *
 * Phạm vi hẹp có chủ ý. Chỉ nhánh đích của PR **trên nhánh của mình**, không
 * phải mọi nhánh của đồng nghiệp. Cùng repo, vì `baseRefName` là tên nhánh
 * trong chính repo chứa PR. Và nhánh môi trường bị loại — thiếu bước ấy thì
 * mọi PR nhắm vào `ctalk/develop` sẽ đẻ ra một card cho chính nhánh môi
 * trường đó.
 */
export function prBaseBranches(
  mine: Array<{ repo: string; name: string; prs: PullRequest[] }>,
  envBranches: Set<string>,
): string[] {
  const claimed = new Set(mine.map((b) => `${b.repo}#${b.name}`));
  const out: string[] = [];
  for (const b of mine)
    for (const pr of b.prs) {
      const base = pr.baseRefName?.trim();
      if (!base || envBranches.has(base)) continue;
      const id = `${b.repo}#${base}`;
      if (claimed.has(id) || out.includes(id)) continue;
      out.push(id);
    }
  return out;
}

/** One entry of the user's event feed, reduced to what decides ownership. */
export interface FeedEvent {
  type: string;
  /** `owner/name`. */
  repo: string;
  /** Branch name, without `refs/heads/`. */
  branch: string;
  /** CreateEvent: what was created. */
  refType?: string;
  /** PushEvent: the commit the branch moved to. */
  head?: string;
}

/**
 * Lần push cần hỏi thêm: nhánh không do người dùng tạo, mà họ chỉ có push.
 *
 * Bấm merge một PR trên GitHub cũng đẻ ra một `PushEvent` lên nhánh đích,
 * actor là người bấm. Thật: `pinkc0cb` tạo `feature/release-2026-11-08`, người
 * dùng merge PR #1885 từ nhánh resolve của họ vào đó, và feed ghi "windxfeng
 * push lên feature/release-2026-11-08" — luật push nhận luôn nhánh của người
 * khác. Phân biệt được nhờ `head`: lần bấm nút thì `head` chính là merge commit
 * của PR.
 *
 * Chỉ nhánh không có CreateEvent mới phải hỏi: tự tạo nhánh thì đã là bằng
 * chứng, push sau đó bằng cách nào cũng không đổi gì.
 */
export function pushHeadsToCheck(events: FeedEvent[]): Array<{ repo: string; oid: string }> {
  const created = new Set(
    events
      .filter((e) => e.type === "CreateEvent" && e.refType === "branch")
      .map((e) => `${e.repo}#${e.branch}`),
  );
  const out: Array<{ repo: string; oid: string }> = [];
  for (const e of events) {
    if (e.type !== "PushEvent" || !e.head) continue;
    if (created.has(`${e.repo}#${e.branch}`)) continue;
    if (!out.some((x) => x.repo === e.repo && x.oid === e.head))
      out.push({ repo: e.repo, oid: e.head });
  }
  return out;
}

/**
 * Nhánh người dùng tạo, hoặc push lên bằng tay — `owner/repo#branch`.
 *
 * `mergeHeads` là những `head` đã được xác nhận là merge commit của một PR:
 * push kiểu đó không tính. Một nhánh vẫn được nhận nếu nó còn **bất kỳ** event
 * nào khác đứng được — tạo nó, hay một lần push thật.
 */
export function pushedBranches(
  events: FeedEvent[],
  mergeHeads: Set<string>,
): Set<string> {
  const out = new Set<string>();
  for (const e of events) {
    if (!e.repo || !e.branch) continue;
    if (e.type === "CreateEvent" && e.refType === "branch")
      out.add(`${e.repo}#${e.branch}`);
    else if (e.type === "PushEvent" && !(e.head && mergeHeads.has(e.head)))
      out.add(`${e.repo}#${e.branch}`);
  }
  return out;
}

export function mineBy(
  branch: RemoteBranch,
  me: Identity,
  pushed?: Set<string>,
): MineBy {
  const lower = (s: string) => s.trim().toLowerCase();
  if (pushed?.has(`${branch.repo}#${branch.name}`)) return "push";
  if (branch.login && me.logins.some((l) => lower(l) === lower(branch.login)))
    return "login";
  return null;
}

/**
 * Re-exported, not defined here.
 *
 * It moved to `lib/jira/branch-keys.ts` when the SDK release module turned out
 * to need it too: importing it across a module boundary made that module
 * unbuildable without this one. Kept exported from here so this module's own
 * call sites read the same as they always did.
 */
export { extractIssueKeys } from "@/lib/jira/branch-keys";

/**
 * The Jira key a branch names, uppercased — `task/vtl-560-pin` → `VTL-560`.
 *
 * Matching is restricted to project keys the user has listed rather than to a
 * general `LETTERS-DIGITS` shape, because that shape is far too common in
 * branch names to guess at: `feature/release-2026-08-31` would yield the key
 * "RELEASE-2026" and quietly create a card for a ticket that does not exist.
 */
export function extractIssueKey(branch: string, projectKeys: string[]): string {
  for (const raw of projectKeys) {
    const key = raw.trim();
    if (!key) continue;
    // Bounded on both sides so `VT` does not match inside `VTL-560`, and the
    // digits are not clipped short by a following `-`.
    const m = branch.match(
      new RegExp(`(?:^|[^a-z0-9])(${escapeRe(key)})[-_]?(\\d+)(?![0-9])`, "i"),
    );
    if (m) return `${key.toUpperCase()}-${m[2]}`;
  }
  return "";
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Words that take the `WORD-123` shape in branch names without being tickets. */
const NOT_A_PROJECT = new Set([
  "release",
  "feature",
  "task",
  "fix",
  "hotfix",
  "bugfix",
  "chore",
  "refactor",
  "test",
  "tests",
  "build",
  "ci",
  "docs",
  "doc",
  "wip",
  "tmp",
  "temp",
  "dev",
  "develop",
  "main",
  "master",
  "staging",
  "prod",
  "v",
  "version",
  "rc",
  "beta",
  "alpha",
  "sprint",
  "week",
  "day",
  "part",
  "step",
  "phase",
  "ios",
  "android",
]);

/**
 * What a PR says about the branch, collapsed to the three states that change
 * where a card belongs.
 *
 * A closed-but-unmerged PR reports `none`: the branch is back to being open
 * work, and advancing a card because its PR was rejected would be backwards.
 */
export type PrPhase = "none" | "open" | "merged";

export function prPhase(pr: PullRequest | null): PrPhase {
  if (!pr) return "none";
  if (pr.state === "MERGED") return "merged";
  // A draft is explicitly "not ready to look at", so it is still coding.
  if (pr.state === "OPEN" && !pr.isDraft) return "open";
  return "none";
}

export interface PrBadge {
  label: string;
  tone: "done" | "prog" | "warn" | "muted";
}

export function prBadge(pr: PullRequest | null): PrBadge | null {
  if (!pr) return null;
  if (pr.state === "MERGED")
    return { label: `#${pr.number} merged`, tone: "done" };
  if (pr.state === "CLOSED")
    return { label: `#${pr.number} đóng`, tone: "warn" };
  if (pr.isDraft) return { label: `#${pr.number} nháp`, tone: "muted" };
  // Trạng thái rỗng nghĩa là **chưa hỏi GitHub**, không phải "đang mở".
  //
  // Ghim một PR chỉ lưu số của nó, cố ý: trạng thái để lần quét sau hỏi theo
  // số. Trong lúc chờ, rơi xuống nhãn "chờ review" là bịa ra một sự thật —
  // #416 ghim xong hiện "chờ review" trong khi nó đã merged từ hôm trước, và
  // người đọc kết luận là bảng bị kẹt.
  if (!pr.state) return { label: `#${pr.number} chưa quét`, tone: "muted" };
  return { label: `#${pr.number} chờ review`, tone: "prog" };
}

/**
 * The single string a card stores for its PR.
 *
 * `DRAFT` is folded in alongside GitHub's three states rather than kept as a
 * separate flag: a card needs one column to compare and one word to show, and
 * "open but draft" is a different thing to a reader than "open".
 */
export function prStateTag(pr: PullRequest | null): string {
  if (!pr) return "";
  return pr.state === "OPEN" && pr.isDraft ? "DRAFT" : pr.state;
}

/**
 * What a GitHub URL pasted into the card editor points at.
 *
 * Accepts whatever the user has in the clipboard rather than demanding a
 * particular page: the branch view, the pull request, or just the repository.
 * Branch names here contain slashes (`ctalk/bugfix/VTL-737`), so everything
 * after `/tree/` is the branch — splitting on the last slash would truncate it.
 */
export interface GitHubLink2 {
  /** `owner/name`. */
  repo: string;
  branch?: string;
  prNumber?: number;
}

export function parseGitHubLink(input: string): GitHubLink2 | null {
  const raw = input.trim();
  if (!raw) return null;

  // Bare `owner/name`, which is what people usually type when they mean a repo.
  const bare = raw.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (bare) return { repo: `${bare[1]}/${bare[2]}` };

  const m = raw.match(
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)(?:\/(.*))?$/i,
  );
  if (!m) return null;

  const repo = `${m[1]}/${m[2].replace(/\.git$/, "")}`;
  const rest = (m[3] ?? "").replace(/[?#].*$/, "").replace(/\/+$/, "");
  if (!rest) return { repo };

  const pr = rest.match(/^pull\/(\d+)/);
  if (pr) return { repo, prNumber: Number(pr[1]) };

  const tree = rest.match(/^(?:tree|blob)\/(.+)$/);
  if (tree) return { repo, branch: decodeURIComponent(tree[1]) };

  // Some other page under the repo (commits, issues…). The repo is still useful.
  return { repo };
}

/**
 * A repo name short enough for a card, e.g. `atthetalk/viptalk-ios-x` → `ios-x`.
 *
 * The owner is dropped — every watched repo shares it — and so is whatever
 * prefix all the watched repos have in common, which here is the product name
 * stamped on each one. What is left is the part that actually distinguishes
 * them. With a single repo configured there is nothing to distinguish, so the
 * common prefix is not stripped and the name stays whole.
 */
export function shortRepo(repo: string, all: string[]): string {
  const name = (repo.split("/")[1] ?? repo).trim();
  if (!name) return "";

  const names = all.map((r) => (r.split("/")[1] ?? r).trim()).filter(Boolean);
  if (names.length < 2) return name;

  // Longest shared prefix, then trimmed back to a separator so a name is never
  // cut mid-word: `viptalk-ios-x` and `viptalk-ipad` must not yield `ios-x` and
  // `pad` from a shared `viptalk-i`.
  let prefix = names[0];
  for (const n of names.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < n.length && prefix[i] === n[i]) i++;
    prefix = prefix.slice(0, i);
  }
  const cut = Math.max(
    prefix.lastIndexOf("-"),
    prefix.lastIndexOf("_"),
    prefix.lastIndexOf("."),
  );
  if (cut <= 0) return name;

  const trimmed = name.slice(cut + 1);
  return trimmed || name;
}

/**
 * What to print on a card for a repo.
 *
 * A name the user chose wins, because the shortest true name is still not the
 * one in their head: `matrix-rust-sdk-ruma` is "SDK" to the person who works in
 * it, and a card has room for one of those but not the other.
 */
export function repoLabel(
  repo: string,
  labels: Record<string, string>,
  all: string[],
): string {
  return labels[repo]?.trim() || shortRepo(repo, all);
}

/**
 * Colours a repo chip can take.
 *
 * Named after the app's own tokens rather than fixed hex, so a chip keeps its
 * contrast when the theme flips — `warn` is amber on white and a lighter amber
 * on black, which a hardcoded `#b8791b` would not be.
 */
export const REPO_COLORS = [
  "cam",
  "đen",
  "đỏ",
  "vàng",
  "xanh lá",
  "xanh dương",
  "tím",
  "ngọc",
] as const;

/**
 * Written out in full because Tailwind reads class names literally — building
 * them by interpolation would leave every one of these out of the stylesheet.
 */
const REPO_COLOR_CLASS: Record<string, string> = {
  cam: "border-orange bg-orange-soft text-orange",
  đen: "border-ink bg-surface-2 text-ink",
  đỏ: "border-crit bg-crit-soft text-crit",
  vàng: "border-warn bg-warn-soft text-warn",
  "xanh lá": "border-good bg-good-soft text-good",
  "xanh dương": "border-blue bg-blue-soft text-blue",
  tím: "border-ot bg-ot-soft text-ot",
  ngọc: "border-accent bg-accent-soft text-accent-ink",
};

const REPO_COLOR_NEUTRAL = "border-line-strong bg-surface-2 text-ink-2";

/**
 * The card's left edge, painted in the repo's colour.
 *
 * A stripe costs no horizontal room and is readable before anything is read —
 * scanning a column of cards, which repo each one belongs to lands before the
 * ticket key does. Written out literally for the same reason as the chip
 * classes: Tailwind never sees an interpolated name.
 */
const REPO_EDGE_CLASS: Record<string, string> = {
  cam: "border-l-orange",
  đen: "border-l-ink",
  đỏ: "border-l-crit",
  vàng: "border-l-warn",
  "xanh lá": "border-l-good",
  // The same darker blue the chip fills with — a pale edge on a white card
  // is barely an edge at all.
  "xanh dương": "border-l-blue-ink",
  tím: "border-l-ot",
  ngọc: "border-l-accent",
};

/**
 * The CSS custom property each repo colour resolves to.
 *
 * The class map above cannot paint two colours at once, and a card whose fix
 * spans two repositories has to say so at a glance — the left edge is the one
 * thing read before the text is. Keeping the same tokens means the pair
 * follows the light/dark flip exactly as the single-colour edge does.
 */
const REPO_EDGE_VAR: Record<string, string> = {
  cam: "var(--color-orange)",
  đen: "var(--color-ink)",
  đỏ: "var(--color-crit)",
  vàng: "var(--color-warn)",
  "xanh lá": "var(--color-good)",
  "xanh dương": "var(--color-blue-ink)",
  tím: "var(--color-ot)",
  ngọc: "var(--color-accent)",
};

export function repoEdgeVar(color: string | undefined): string {
  return REPO_EDGE_VAR[(color ?? "").trim()] ?? "var(--color-line-strong)";
}

export function repoEdgeClass(color: string | undefined): string {
  return REPO_EDGE_CLASS[(color ?? "").trim()] ?? "border-l-line-strong";
}

/**
 * The chip, filled solid rather than tinted.
 *
 * A tinted chip shows mostly its pale background, and those backgrounds are far
 * closer together than the colours they are derived from — measured on this
 * palette, `orange-soft` and `crit-soft` are ΔE 6 apart while the full-strength
 * pair is ΔE 26. Red and orange side by side were unreadable for exactly that
 * reason: the eye was being given the weakest version of the difference.
 *
 * `text-ground` rather than a fixed white: ground is near-white in the light
 * theme and near-black in the dark one, which is the right side of each of
 * these fills in both — the same token flip the rest of the app relies on.
 */
const REPO_SOLID_CLASS: Record<string, string> = {
  cam: "bg-orange text-ground",
  // Rust's mark is black, and a monochrome mark is black on light and white on
  // dark — which is exactly what `ink` already does. Nothing else in the
  // palette separates from orange this far, in colour or in lightness.
  đen: "bg-ink text-ground",
  đỏ: "bg-crit text-ground",
  vàng: "bg-warn text-ground",
  "xanh lá": "bg-good text-ground",
  "xanh dương": "bg-blue-ink text-ground",
  tím: "bg-ot text-ground",
  ngọc: "bg-accent text-ground",
};

export function repoSolidClass(color: string | undefined): string {
  return REPO_SOLID_CLASS[(color ?? "").trim()] ?? "bg-ink-3 text-ground";
}

export function repoColorClass(color: string | undefined): string {
  return REPO_COLOR_CLASS[(color ?? "").trim()] ?? REPO_COLOR_NEUTRAL;
}

/** Everything needed to draw one repo chip. */
export function repoChip(
  repo: string,
  labels: Record<string, string>,
  colors: Record<string, string>,
  all: string[],
): { text: string; cls: string; edge: string; solid: string } {
  return {
    text: repoLabel(repo, labels, all),
    cls: repoColorClass(colors[repo]),
    edge: repoEdgeClass(colors[repo]),
    solid: repoSolidClass(colors[repo]),
  };
}

/** The link a card should show — the branch when known, else the PR, else the repo. */
export function githubLinkOf(card: {
  repo: string;
  branch: string;
  prUrl: string;
}): string {
  if (card.repo && card.branch) {
    return `https://github.com/${card.repo}/tree/${card.branch.split("/").map(encodeURIComponent).join("/")}`;
  }
  if (card.prUrl) return card.prUrl;
  return card.repo ? `https://github.com/${card.repo}` : "";
}

/**
 * One request per branch it targets, best of each.
 *
 * A branch often has several requests at the same environment — a first
 * attempt closed, a second merged — and a card wants the one that says where
 * the work stands, not all the attempts. {@link pickPr} already knows that
 * order, so this is only the grouping around it.
 */
export type { CardPr };

export function prsForCard(prs: PullRequest[]): CardPr[] {
  const byBase = new Map<string, PullRequest[]>();
  for (const p of prs) {
    const base = p.baseRefName ?? "";
    const at = byBase.get(base);
    if (at) at.push(p);
    else byBase.set(base, [p]);
  }
  return (
    [...byBase.values()]
      .flatMap((group) => {
        const best = pickPr(group);
        return best
          ? [
              {
                number: best.number,
                url: best.url,
                state: prStateTag(best),
                base: best.baseRefName ?? "",
              },
            ]
          : [];
      })
      // Sorted so the same set of requests always serializes the same way: the
      // scan compares this against what a card stores to decide whether to
      // write, and an order that follows GitHub's reply would make every card
      // look changed on the scan after GitHub shuffled it.
      .sort((a, b) => a.number - b.number)
  );
}


/**
 * A pull request reference as somebody would paste it.
 *
 * A full URL, a `#1322`, or the bare number — all three are things a person
 * copies out of GitHub, and rejecting two of them would only teach the user
 * which one this box wanted.
 */
export function parsePrRef(raw: string): number {
  const text = raw.trim();
  if (!text) return 0;
  const fromUrl = text.match(/\/pull\/(\d+)/);
  const n = Number(fromUrl ? fromUrl[1] : text.replace(/^#/, ""));
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * The scan's answer, with the user's pins put back.
 *
 * Only the *number* is pinned. Its state comes from `fresh` when GitHub was
 * asked about that number, and otherwise from what the card already held —
 * never from whichever request the scan would have chosen instead, which is
 * the wrong one by definition or it would not have been pinned.
 *
 * A pin also survives GitHub having nothing to say. The request that carried
 * the work often belongs to a resolve branch, so it is absent from the feature
 * branch's own requests every single scan; treating that absence as "the pin
 * is stale" would undo the correction on the next tick.
 */
/**
 * Đóng dấu `branchGone` cho **từng nửa**, rồi gỡ nửa đã mất mà chẳng mang gì.
 *
 * Phép kiểm "mất nhánh" vốn đã trả lời đúng cho một nửa, nhưng chỉ được hỏi khi
 * **mọi** nửa đều mất — để quyết định có mời dọn cả card hay không. Card nửa
 * sống nửa chết thì không ai hỏi, và nửa chết đi tiếp với `branchGone: false`.
 *
 * Thấy trên bảng: card VT-3136 có nửa iOS chạy tới staging, còn nửa SDK trỏ vào
 * `ctalk/feature/VT-3011` — nhánh GitHub trả 404 — mà vẫn vẽ ba dòng "chưa tạo
 * PR". Đọc ra là "việc chưa bắt đầu", trong khi sự thật là không còn nhánh nào
 * để bắt đầu.
 *
 * **Gỡ, nhưng chỉ khi nửa đó rỗng.** Nhánh biến mất ở team này thường nghĩa là
 * việc đã release rồi xoá nhánh — gỡ sạch mọi nửa mất nhánh sẽ xoá luôn hồ sơ
 * của việc đã xong: số PR, chỗ nó đã merge tới. Nửa chưa từng có PR nào thì
 * không có hồ sơ gì để giữ.
 *
 * Không bao giờ gỡ nửa cuối cùng. Card mất sạch nhánh là chuyện khác và đã có
 * đường riêng — danh sách "nhánh không còn tồn tại", nơi người dùng tự quyết
 * xoá cả card, vì card có thể mang ghi chú.
 */
export function settleSides<T extends CardSide>(
  sides: T[],
  isGone: (side: T) => boolean,
): T[] {
  const stamped = sides.map((s) =>
    s.branchGone === isGone(s) ? s : { ...s, branchGone: isGone(s) },
  );
  const keep = stamped.filter((s) => !(s.branchGone && !s.prs.length));
  return keep.length ? keep : stamped;
}


export function mergeCardPrs(
  scanned: CardPr[],
  stored: CardPr[],
  fresh: Map<number, PullRequest> = new Map(),
): CardPr[] {
  const pins = stored.filter((p) => p.pinned && p.number);
  if (!pins.length) return scanned;

  const pinnedBases = new Set(pins.map((p) => p.base));
  const out = scanned.filter((p) => !pinnedBases.has(p.base));
  for (const pin of pins) {
    const live = fresh.get(pin.number);
    out.push(
      live
        ? {
            number: live.number,
            url: live.url,
            state: prStateTag(live),
            base: pin.base,
            pinned: true,
          }
        : pin,
    );
  }
  return out.sort((a, b) => a.number - b.number);
}

export function serializeCardPrs(list: CardPr[]): string {
  return list.length ? JSON.stringify(list) : "";
}

/**
 * Read the stored list, falling back to the card's single PR fields.
 *
 * The fallback is what a card written before this column existed looks like,
 * and it is also the shape a hand-edited card keeps — so nothing has to be
 * rescanned before its request shows up again.
 */
export function parseCardPrs(
  raw: string,
  card: { prNumber: number | null; prUrl: string; prState: string; prBase: string },
): CardPr[] {
  try {
    const v = JSON.parse(raw) as unknown;
    if (Array.isArray(v)) {
      const out = v.flatMap((x) => {
        const o = x as Record<string, unknown>;
        return typeof o?.number === "number" && o.number
          ? [
              {
                number: o.number,
                url: String(o.url ?? ""),
                state: String(o.state ?? ""),
                base: String(o.base ?? ""),
                ...(o.pinned ? { pinned: true as const } : {}),
              },
            ]
          : [];
      });
      if (out.length) return out;
    }
  } catch {
    /* fall through to the single-PR fields */
  }
  return card.prNumber && card.prState
    ? [
        {
          number: card.prNumber,
          url: card.prUrl,
          state: card.prState,
          base: card.prBase,
        },
      ]
    : [];
}

/** The flat GitHub columns a card has always had, as one side. */
export interface FlatSide {
  repo: string;
  branch: string;
  prs: string;
  prNumber: number | null;
  prUrl: string;
  prState: string;
  prBase: string;
  envState: string;
  landedVia: string;
  branchGone: boolean;
  localAhead: number;
  localOnly: boolean;
  localPath: string;
  branchUpdatedAt: number | null;
}

export function serializeCardSides(list: CardSide[]): string {
  return list.length ? JSON.stringify(list) : "";
}

/**
 * Read the stored sides, falling back to the card's flat columns as one side.
 *
 * The fallback is what every card looks like before this column existed, and
 * it is also what a card touched by an older build of the app keeps — so no
 * rescan is needed before a card works again.
 */
/**
 * Dựng một `CardSide` từ dữ liệu rời rạc — **nơi duy nhất** quyết hình dạng nó.
 *
 * Trước đây ba chỗ tự liệt kê từng trường: vòng quét, bộ đọc, và đường lùi về
 * cột phẳng. Hai hậu quả đo được:
 *
 * - Bộ đọc **quên `pinned`**, nên cờ ghim nhánh ghi xuống rồi không bao giờ
 *   đọc lại được: người dùng ghim một nhánh, lần quét sau trỏ lại như chưa có
 *   gì, và mọi `if (!side.pinned)` phía sau là code chết.
 * - Vòng quét xếp `baseAt, baseBranch, behind`, bộ đọc xếp `baseAt, behind,
 *   baseBranch`. `serializeCardSides` là `JSON.stringify` trần nên giữ thứ tự
 *   chèn ⇒ hai chuỗi không bao giờ bằng nhau ⇒ phép so "card này có gì đổi
 *   không" luôn trả lời "có" ⇒ mỗi lần quét ghi lại toàn bộ bảng.
 *
 * Một hàm thì cả hai lỗi đó không còn chỗ để tồn tại: thêm trường mới chỉ sửa
 * ở đây, và thứ tự chỉ có một.
 */
export function cardSide(x: {
  repo: string;
  branch?: string;
  prs?: CardPr[];
  envState?: string;
  landedVia?: string;
  branchGone?: boolean;
  localAhead?: number;
  localOnly?: boolean;
  localPath?: string;
  branchUpdatedAt?: number | null;
  baseAt?: number | null;
  behind?: number | null;
  baseBranch?: string;
  pinned?: boolean;
}): CardSide {
  const side: CardSide = {
    repo: x.repo,
    branch: x.branch ?? "",
    prs: x.prs ?? [],
    envState: x.envState ?? "",
    landedVia: x.landedVia ?? "",
    branchGone: Boolean(x.branchGone),
    localAhead: x.localAhead ?? 0,
    localOnly: Boolean(x.localOnly),
    localPath: x.localPath ?? "",
    branchUpdatedAt: x.branchUpdatedAt ?? null,
    baseAt: x.baseAt ?? null,
    behind: x.behind ?? null,
    baseBranch: x.baseBranch ?? "",
  };
  // Chỉ gắn khi bật: một `pinned: false` nằm trong JSON sẽ làm chuỗi của card
  // chưa ghim khác chuỗi của card chưa ghim ở bản cũ, mà chuỗi ấy là thứ phép
  // so "có gì đổi không" đọc.
  if (x.pinned) side.pinned = true;
  return side;
}

export function parseCardSides(raw: string, row: FlatSide): CardSide[] {
  try {
    const v = JSON.parse(raw) as unknown;
    if (Array.isArray(v)) {
      const out = v.flatMap((x) => {
        const o = x as Record<string, unknown>;
        if (typeof o?.repo !== "string" || !o.repo) return [];
        return [
          cardSide({
            repo: o.repo,
            branch: String(o.branch ?? ""),
            prs: parseCardPrs(
              typeof o.prs === "string" ? o.prs : JSON.stringify(o.prs ?? []),
              { prNumber: null, prUrl: "", prState: "", prBase: "" },
            ),
            envState: String(o.envState ?? ""),
            landedVia: String(o.landedVia ?? ""),
            branchGone: Boolean(o.branchGone),
            localAhead: Number(o.localAhead) || 0,
            localOnly: Boolean(o.localOnly),
            localPath: String(o.localPath ?? ""),
            // Thiếu thì `null`, không phải 0: chưa đo được khác hẳn với đo rồi
            // và ra "đã up to date".
            branchUpdatedAt:
              typeof o.branchUpdatedAt === "number" ? o.branchUpdatedAt : null,
            baseAt: typeof o.baseAt === "number" ? o.baseAt : null,
            behind: typeof o.behind === "number" ? o.behind : null,
            baseBranch: typeof o.baseBranch === "string" ? o.baseBranch : "",
            pinned: Boolean(o.pinned),
          }),
        ];
      });
      if (out.length) return out;
    }
  } catch {
    /* fall through to the flat columns */
  }
  return row.repo || row.branch
    ? [
        cardSide({
          repo: row.repo,
          branch: row.branch,
          prs: parseCardPrs(row.prs, row),
          envState: row.envState,
          landedVia: row.landedVia,
          branchGone: row.branchGone,
          localAhead: row.localAhead,
          localOnly: row.localOnly,
          localPath: row.localPath,
          branchUpdatedAt: row.branchUpdatedAt,
        }),
      ]
    : [];
}

/**
 * The side whose fields the card's flat columns hold.
 *
 * The first, which the scan orders by how far behind the work is — so the flat
 * columns, and everything still reading them, describe the half that is
 * holding the ticket up rather than whichever repository was scanned first.
 */
export function primarySide(sides: CardSide[]): CardSide | null {
  return sides[0] ?? null;
}

/** A {@link CardPr} back in the shape {@link prBadge} reads. */
export function asPullRequest(p: CardPr): PullRequest {
  return {
    number: p.number,
    url: p.url,
    state: p.state === "DRAFT" ? "OPEN" : p.state,
    isDraft: p.state === "DRAFT",
    baseRefName: p.base || undefined,
  };
}

/** A card's stored PR fields, back in the shape {@link prBadge} reads. */
export function cardPr(card: {
  prNumber: number | null;
  prUrl: string;
  prState: string;
  prBase?: string;
}): PullRequest | null {
  if (!card.prNumber || !card.prState) return null;
  return {
    number: card.prNumber,
    url: card.prUrl,
    state: card.prState === "DRAFT" ? "OPEN" : card.prState,
    isDraft: card.prState === "DRAFT",
    baseRefName: card.prBase || undefined,
  };
}

/**
 * Which column a branch belongs in, given where its code actually is.
 *
 * Read from the far end backwards: the furthest environment the code has
 * reached wins, because that is a fact about the repository rather than an
 * intention recorded on a PR. Only when it has reached none of them does the
 * PR get a say.
 *
 * A merged PR whose commits are in no environment lands on the last pre-merge
 * step rather than the first. That is the squash-merge case — the original
 * commits never appear in the target branch, so containment can never confirm
 * it — and "merged, not yet seen anywhere" is nearer the truth than "still
 * being written".
 */
export function stageFor(
  envState: EnvState,
  pr: PullRequest | null,
  stages: StageConfig[],
  /** Every request on the branch, so "queued for an environment" can be seen. */
  prs: PullRequest[] = pr ? [pr] : [],
  /** Environments a build carries this work in, from those builds' release notes. */
  builtBranches: readonly string[] = [],
  /**
   * Tên nhánh, để chọn cột điểm bắt đầu theo loại — `feature`, `bugfix`, …
   *
   * Chỉ dùng ở nhánh cuối của hàm, lúc chưa có PR nào. Mặc định rỗng nên mọi
   * người gọi cũ vẫn đúng: không biết tên nhánh thì rơi vào cột không kén, y
   * như trước khi có cột theo loại.
   */
  branchName: string = "",
): string {
  const queued = new Set(
    prs
      .filter((p) => p.state === "OPEN" && !p.isDraft && p.baseRefName)
      .map((p) => p.baseRefName as string),
  );
  /**
   * Environments a request of this branch was actually merged into.
   *
   * Containment alone was not enough. This team merges through a resolve
   * branch, so what landed carries different SHAs from what is on the feature
   * branch; and a branch keeps growing after its request merges, so its tip is
   * permanently "ahead" of the environment its work is already in. Both make
   * containment answer "no" about work that is plainly there — a request
   * merged into `develop` is direct evidence, the same kind as a build.
   */
  const mergedInto = new Set(
    prs
      .filter((p) => p.state === "MERGED" && p.baseRefName)
      .map((p) => p.baseRefName as string),
  );
  /**
   * Whether this branch ever contributed anything at all.
   *
   * `aheadBy: 0` says the branch adds nothing the environment does not already
   * have — which is what a merged branch looks like, and equally what an empty
   * one looks like. A branch cut from `ctalk/develop` and then abandoned is
   * zero ahead of every environment for ever, and reading that as "its work is
   * in staging" put a card in `đã merge staging` with a closed request, no
   * staging request and no staging build anywhere on it.
   *
   * A merged request is the thing that tells the two apart. Work here reaches
   * the later environments by the branches themselves being promoted, not by a
   * request per ticket, so containment is still the right signal — it just has
   * to be about a branch that put something in.
   */
  const everMerged = prs.some((p) => p.state === "MERGED");

  const phase = prPhase(pr);
  /**
   * Whether the request is in the state a column asks for.
   *
   * Empty asks for nothing, so it is true — that is what makes every field on a
   * column a condition rather than a mode: fill one in and it has to hold, leave
   * it blank and it is not looked at. The control for this used to be greyed out
   * on any column naming a branch, which made a column's meaning depend on which
   * boxes the screen would let you reach.
   */
  const phaseOk = (want: StageConfig["phase"]) =>
    !want || (want === "open" ? phase === "open" : phase === "none");

  /**
   * Cột kén loại mà **không** kén PR giành nhánh trước mọi thứ khác.
   *
   * Nhánh resolve là ví dụ, và là lý do cột này tồn tại: nó chở hàng chứ không
   * phải một bậc của việc, nên nó phải ở yên một chỗ kể cả khi PR của nó đã
   * merge vào staging. Xét trước vòng môi trường bên dưới, vì chính vòng đó sẽ
   * kéo nó đi theo PR.
   *
   * Chỉ cột `phase` rỗng mới có quyền này. Cột kén loại mà `phase: "nopr"` —
   * `feature`, `bugfix`, `task` — vẫn chỉ là điểm bắt đầu, và nhả nhánh ra ngay
   * khi PR đầu tiên mở.
   */
  const sticky = stages.find(
    (s) => !s.branch && s.reach !== "gone" && !s.phase && s.kind.trim() && kindMatches(branchName, s.kind),
  );
  if (sticky) return sticky.name;

  for (let i = stages.length - 1; i >= 0; i--) {
    const step = stages[i];
    // `gone` is not about containment — it is about the branch being deleted,
    // which {@link cardStage} decides from the sides. Reading it here would make
    // it behave as "chờ merge", which is what it silently did.
    if (!step.branch || step.reach === "gone") continue;
    // `merged` asks the repository; `queued` asks the pull requests.
    //
    // A pull request aimed straight at an environment branch belongs to that
    // environment, review or not — a bugfix here is reviewed and merged
    // directly into `ctalk/develop`, so "waiting on review" and "queued for
    // develop" are the same day of work. The review column is for a request
    // aimed somewhere that is *not* an environment: a task branch going into a
    // feature branch, which is still a long way from anywhere runnable.
    // `merged` asks the repository, `queued` asks the pull requests, and
    // `built` asks the build that named this ticket in its release notes. The
    // build is the only one of the three that is a claim by a person rather
    // than a fact about a graph, which is why it is only trusted for the exact
    // branch it names: a build of the team's own environment says nothing
    // about integration, even though the code may well be in both.
    const reached =
      step.reach === "built"
        ? builtBranches.includes(step.branch)
        : step.reach === "merged"
          ? (everMerged && hasArrived(envState, step)) ||
            mergedInto.has(step.branch)
          : queued.has(step.branch);
    if (reached && phaseOk(step.phase)) return step.name;
  }

  // The terminal step also has no branch, but it is not a pre-merge step and a
  // squash merge must not land in it — "merged, not yet seen anywhere" would
  // otherwise read as "shipped and cleaned up", which is the far end of the
  // board. Only {@link cardStage} may put a card there.
  const pre = stages.filter((s) => !s.branch && s.reach !== "gone");
  /**
   * Đã merge mà chưa thấy ở môi trường nào — về cột "PR đang mở".
   *
   * Trước đây lấy cột pre **cuối cùng**, hồi đó tình cờ chính là `review`. Thứ
   * tự cột là của người dùng, và khi họ xếp `feature` sau `review` thì "cột
   * cuối" thành `feature` — một PR đã merge bỗng rơi vào cột của nhánh chưa mở
   * PR. Hỏi thẳng cột nào nói về PR thay vì dựa vào chỗ nó tình cờ đứng.
   *
   * Vẫn lấy cái cuối cùng trong số đó: nhiều cột PR thì cái xa nhất là cái gần
   * "đã merge" nhất.
   */
  if (phase === "merged") {
    const open = pre.filter((s) => s.phase === "open");
    return (
      open[open.length - 1]?.name ??
      pre[pre.length - 1]?.name ??
      stages[0]?.name ??
      ""
    );
  }

  const want = phase === "open" ? "open" : "nopr";
  /**
   * Cột kén đúng loại nhánh này thắng cột không kén.
   *
   * Thứ tự thử là cả luật: một nhánh `feature` chưa mở PR vào cột `feature`;
   * một nhánh `task` không khớp cột kén nào nên rơi về cột chung. Bỏ hết cột
   * kén đi thì dòng thứ hai là đúng hành vi cũ — nên bảng của ai chưa khai
   * loại nào vẫn chạy y hệt.
   */
  /**
   * Cột "PR đang mở" nhận **những cặp** `nhánh loại X → nhánh loại Y`.
   *
   * Cột chưa khai cặp nào thì im. Trước đây cột `review` chỉ hỏi "có PR đang
   * mở" và chạy đúng do may — PR nhắm vào môi trường đã bị cột môi trường
   * giành ở vòng trên, nên phần còn lại tình cờ đúng là PR vào nhánh feature.
   * Khi luật là những cặp thì chưa khai phải im: một cột vơ hết là cách cũ
   * quay lại qua cửa sau.
   *
   * Nhiều cặp là một cột chứ không phải nhiều cột: `task → feature` và
   * `bugfix → feature` cùng là một bước việc, user thấy một cột "đang review".
   * Vế nguồn để trống thì nhận mọi loại nhánh.
   */
  const base = pr?.baseRefName ?? "";
  const hits = pre.flatMap((stage) => {
    if (stage.phase !== "open") return [];
    const pair = stage.pairs.find(
      (r) =>
        r.into.trim() &&
        kindMatches(base, r.into) &&
        (!r.from.trim() || kindMatches(branchName, r.from)),
    );
    return pair ? [{ stage, pair }] : [];
  });
  if (want === "open") {
    // Cặp kén cả hai vế thắng cặp chỉ kén đích: khai càng cụ thể càng ưu tiên.
    return (
      (hits.find((h) => h.pair.from.trim()) ?? hits[0])?.stage.name ??
      pre.find((s) => s.phase === "nopr" && s.kind.trim() && kindMatches(branchName, s.kind))
        ?.name ??
      pre.find((s) => s.phase === "nopr" && !s.kind.trim())?.name ??
      pre[0]?.name ??
      stages[0]?.name ??
      ""
    );
  }

  const fitting = pre.find(
    (s) => s.phase === want && s.kind.trim() && kindMatches(branchName, s.kind),
  );
  return (
    (
      fitting ??
      pre.find((s) => s.phase === want && !s.kind.trim()) ??
      pre.find((s) => s.phase === want) ??
      pre[0] ??
      stages[0]
    )?.name ?? ""
  );
}

/**
 * The column a card belongs in, from what the card itself stores.
 *
 * One rule, one place. It was written out three times — the key-matched scan
 * rows, the branch-matched ones, and the cheap pull-request refresh — and a
 * rule copied three times is a rule that drifts. The hand-edit path had no
 * copy at all, which is why typing a build number in moved nothing until the
 * next scan.
 *
 * Needs no network: every input is already on the card. The furthest half
 * decides, and the build counts — see {@link stageFor}.
 */
export function cardStage(
  sides: CardSide[],
  builds: CardBuild[],
  stages: StageConfig[],
): string {
  const names = stages.map((s) => s.name);
  const built = builds.flatMap((b) => (b.branch ? [b.branch] : []));
  let best = "";
  for (const side of sides) {
    const prs = side.prs.map(asPullRequest);
    const target = stageFor(
      parseEnvState(side.envState),
      pickPr(prs),
      stages,
      prs,
      built,
      side.branch,
    );
    if (names.indexOf(target) > names.indexOf(best)) best = target;
  }

  /**
   * Cột cuối, trên đúng một nhân chứng: code đã có trong trunk.
   *
   * Trước đây có hai nhân chứng khác — Jira đóng ticket, và nhánh đã bị xoá
   * sạch — và cả hai đều là chuyện *người ta nói* chứ không phải chuyện đo
   * được. Jira đóng ticket rồi mở lại việc trên chính key đó là thường ở đây;
   * nhánh bị xoá thì không phân biệt được việc đã phát hành với việc bỏ dở.
   * Containment với trunk thì chỉ có một nghĩa, và đọc thẳng từ đồ thị git.
   *
   * Hệ quả đã biết và đã chọn: nhánh bị xoá trước khi app kịp đo thì card
   * không về được done nữa, phải kéo tay. Sai kiểu nhìn thấy được.
   */
  const end = cleanupStep(stages);
  // The terminal column's own request condition, if it names one. Same rule as
  // every other column: a field filled in has to hold.
  const endPhaseOk =
    !end?.phase ||
    sides.some((side) => {
      const p = prPhase(pickPr(side.prs.map(asPullRequest)));
      return end.phase === "open" ? p === "open" : p === "none";
    });
  if (end && endPhaseOk && reachedTrunk(sides, end.branch.trim()))
    return end.name;

  return best;
}

/**
 * Code của card đã có trong trunk chưa — mọi nửa của nó.
 *
 * `every` vì một fix hai repo chưa xong khi mới phát hành một nửa; danh sách
 * rỗng trả `false`, vì card chưa từng quét khác hẳn card đã phát hành.
 *
 * Điều kiện "từng merge được gì đó" không phải cho vui. `aheadBy: 0` nói nhánh
 * **không thêm gì** trunk chưa có, mà một nhánh vừa cắt ra chưa có commit nào
 * cũng đúng y như vậy — đo trên bảng thật: `master...ctalk/feature/VT-2583_FR-4…`
 * trả về `identical`, trong khi card đó đang ở `đang code` và chưa có PR nào.
 * Luật trần sẽ đẩy nó thẳng vào done. Đây là cùng một cái bẫy, và cùng một
 * thuốc, mà {@link stageFor} đã dùng cho các cột môi trường.
 *
 * PR merge thẳng vào trunk được tính riêng: nhánh vẫn mọc tiếp sau khi PR của
 * nó merge, nên tip của nó "ahead" trunk vĩnh viễn dù việc đã nằm trong đó.
 */
export function reachedTrunk(sides: CardSide[], trunk: string): boolean {
  const owned = sides.filter((s) => s.branch.trim());
  if (!trunk || !owned.length) return false;

  return owned.every((side) => {
    const prs = side.prs.map(asPullRequest);
    if (prs.some((p) => p.state === "MERGED" && p.baseRefName === trunk))
      return true;
    return (
      prs.some((p) => p.state === "MERGED") &&
      hasArrived(parseEnvState(side.envState), { branch: trunk })
    );
  });
}

/**
 * The stage a sync should write, or '' to leave the card alone.
 *
 * Only ever moves a card forward. The user drags cards themselves, and always
 * in the direction of progress; a sync that could also drag them back would
 * undo that work every time GitHub's view lagged — a branch merged and then
 * deployed would be pulled from "đã deploy" back to "đã merge" on every scan.
 *
 * Trừ các cột **điểm bắt đầu**, vốn là anh em chứ không phải bậc: `feature`,
 * `bugfix` và `đang code` đều nói đúng một chuyện — nhánh chưa mở PR — và chỉ
 * khác nhau ở loại nhánh. Đi giữa chúng không phải tiến cũng không phải lùi,
 * nên luật "chỉ tiến" không có gì để bảo vệ ở đây.
 *
 * Thiếu ngoại lệ này thì thêm cột theo loại xong chẳng card nào chuyển: đo trên
 * bảng thật, VT-2583 tính ra `feature` (chỉ số 0) trong khi đang ở `đang code`
 * (chỉ số 2), và bị chặn vì lùi. Cột mới sẽ vĩnh viễn rỗng trừ card tạo mới.
 */
export function advanceStage(
  current: string,
  target: string,
  stageNames: string[],
  /**
   * Cấu hình cột, để nhận ra đâu là các cột điểm bắt đầu.
   *
   * Không bắt buộc: thiếu nó thì luật quay về "chỉ tiến" thuần, đúng hành vi
   * trước khi có cột theo loại.
   */
  stages: StageConfig[] = [],
): string {
  if (!target || target === current) return "";
  const to = stageNames.indexOf(target);
  if (to < 0) return "";
  const from = stageNames.indexOf(current);
  // A card in no known column has nowhere to fall back to, so let it land.
  if (from < 0 || to > from) return target;

  const starting = (name: string) => {
    const s = stages.find((x) => x.name === name);
    return Boolean(s && !s.branch.trim() && s.reach !== "gone" && s.phase === "nopr");
  };
  // Cột "dính" (kén loại, không điều kiện PR — cột resolve) không phải một bậc
  // tiến: nó nhận nhánh theo loại bất kể PR đã đi tới đâu. Card tính ra đích
  // này thì về đó, kể cả khi đang đứng ở cột môi trường xa hơn — nếu không,
  // card resolve từng bị kéo sang `develop` (trước khi cột resolve "dính")
  // kẹt ở đó mãi vì luật chỉ-tiến.
  const sticky = (name: string) => {
    const s = stages.find((x) => x.name === name);
    return Boolean(s && !s.branch.trim() && s.reach !== "gone" && !s.phase && s.kind.trim());
  };
  if (sticky(target)) return target;
  return starting(current) && starting(target) ? target : "";
}

/**
 * A readable title from the branch alone — `hir/bugfix/vtl-122-calling-timeout`
 * → `calling timeout`.
 *
 * Used when Jira has nothing to offer, which is not an error case here: the
 * team is mid-migration between boards, so a branch routinely names a ticket
 * the configured project has never heard of. Those cards are still worth
 * having, and a wall of "(chưa có tiêu đề)" would make them unreadable.
 */
export function titleFromBranch(branch: string, issueKey: string): string {
  const tail = branch.split("/").pop() ?? branch;
  const key = issueKey.split("-")[0];
  // No key means there is no ticket reference to strip, and stripping anyway
  // would eat every number in the name — `upgrade_26.09.09_phase1` came out as
  // `upgrade phase`.
  const stripped = key
    ? // Drop every ticket reference, not just the matched one: a branch named
      // for two tickets would otherwise keep the second as noise.
      tail.replace(new RegExp(`${escapeRe(key)}[-_]?\\d+[-_]?`, "gi"), "")
    : tail;
  return stripped.replace(/[-_]+/g, " ").trim() || tail;
}

/* ----------------------------- environments ------------------------------ */

/**
 * Where a branch stands against one environment.
 *
 * Two numbers rather than one because "arrived" has two very different shapes.
 * `ahead === 0` means the environment literally contains the branch's commits.
 * `landed` means the *content* is there while the commits are not — the normal
 * outcome of this team's workflow, where a resolve branch merges the feature
 * with conflicts fixed, so every commit is rewritten on the way in. Squash and
 * rebase merges do the same thing.
 *
 * Reporting `landed` as "not arrived" was this module's worst bug: `git cherry`
 * on a real branch showed 6 commits ahead by SHA and 0 ahead by patch, while
 * the board told the user their shipped work had not shipped.
 */
export interface EnvPos {
  /** Commits the tip has that the environment lacks. null = env branch absent here. */
  ahead: number | null;
  /** Content reached the environment by another route. */
  landed?: boolean;
}

export type EnvState = Record<string, EnvPos>;

export function hasArrived(state: EnvState, env: { branch: string }): boolean {
  const p = state[env.branch];
  return Boolean(p && (p.ahead === 0 || p.landed));
}

/**
 * One environment's status as a card should show it.
 *
 * `behind` carries the commit count because "not there yet" and "not there yet,
 * 47 commits of yours are missing" call for different reactions.
 */
export interface EnvCell {
  env: StageConfig;
  /**
   * `arrived` — the environment contains these exact commits.
   * `landed`  — the content is there, carried in by rewritten commits.
   * `behind`  — genuinely not there yet.
   * `absent`  — this repo has no branch for that environment.
   */
  kind: "arrived" | "landed" | "behind" | "absent";
  ahead: number;
}

export function envLadder(state: EnvState, envs: StageConfig[]): EnvCell[] {
  return envSteps(envs).map((env) => {
    const p = state[env.branch];
    if (!p || p.ahead === null || p.ahead === undefined)
      return { env, kind: "absent" as const, ahead: 0 };
    if (p.ahead === 0) return { env, kind: "arrived" as const, ahead: 0 };
    if (p.landed) return { env, kind: "landed" as const, ahead: p.ahead };
    return { env, kind: "behind" as const, ahead: p.ahead };
  });
}

/**
 * Môi trường xa nhất code đã tới, hoặc null nếu chưa tới đâu.
 *
 * Lấy ô **cuối cùng** đã tới chứ không phải ô đầu: thứ tự `envSteps` là đường
 * đi của code, nên tới được `staging` nghĩa là đã qua cả hai bậc dưới — và
 * bậc đáng nói là bậc cao nhất.
 *
 * `landed` cũng tính là đã tới: nội dung nằm ở đó rồi, chỉ là vào bằng đường
 * khác. Một dãy toàn `behind` trả về null, và đó đúng là "chưa lên môi trường
 * nào" — khác hẳn với chưa đo được, vốn là `absent` và người gọi phải tự phân
 * biệt.
 */
export function envFurthest(cells: EnvCell[]): EnvCell | null {
  let out: EnvCell | null = null;
  for (const c of cells) if (c.kind === "arrived" || c.kind === "landed") out = c;
  return out;
}

/**
 * Reads the stored blob, accepting the shape that predates `landed`.
 *
 * Cards written before the patch-vs-SHA fix hold a bare number per environment.
 * Those stay readable as "ahead by N, nothing known about content" until the
 * next scan replaces them.
 */
export function parseEnvState(raw: string): EnvState {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: EnvState = {};
    for (const [branch, val] of Object.entries(v as Record<string, unknown>)) {
      if (val === null) out[branch] = { ahead: null };
      else if (typeof val === "number") out[branch] = { ahead: val };
      else if (val && typeof val === "object") {
        const o = val as { ahead?: unknown; landed?: unknown };
        out[branch] = {
          ahead: typeof o.ahead === "number" ? o.ahead : null,
          ...(o.landed ? { landed: true } : {}),
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * A branch name that undoes work rather than delivering it.
 *
 * Needed because a revert PR carries the same Jira key as the work it removes,
 * and would otherwise be read as proof the work arrived. Observed live:
 * `ctalk/bugfix/VT-17252` merged on 18/08 and `ctalk/bugfix/VT-17252-revert`
 * merged on 27/08, both into `ctalk/develop`.
 */
export function isRevertBranch(name: string): boolean {
  return /(^|[^a-z])revert([^a-z]|$)/i.test(name);
}

/** Everything a scan needs. Server-side only — it carries the token. */
export interface GitHubConfig {
  token: string;
  repos: string[];
  identity: Identity;
  projectKeys: string[];
  /**
   * Consult the user's GitHub event feed for branches they created or pushed.
   * On by default — it is the only signal that catches a branch pushed before
   * its first own commit, which is the shape of "I just made this branch".
   */
  useEvents: boolean;
  /** Git clones on this machine, read to find branches never pushed. */
  localPaths: string[];
  /**
   * The build channel, which is what "ready to test" really depends on.
   *
   * `buildWorkflow` is the GitHub Actions workflow that produces the installable
   * build (`build.yml` here); `buildRepo` is where those runs live when it is not
   * the repo a card belongs to — the SDK has no build of its own, the iOS app
   * builds for it. `buildApps` maps each environment branch to the App Store
   * Connect app its build is published under, which is how a run is confirmed
   * to have actually reached TestFlight rather than merely compiled.
   */
  buildWorkflow: string;
  buildRepo: string;
  buildApps: Record<string, string>;
  /**
   * This team ships builds at all.
   *
   * Off means the board never mentions one: no boxes on the cards, no "↻ Bản
   * build", no request to Apple even when asked by hand. Everything about
   * TestFlight is written for a team with a mobile app, and for everybody else
   * it is a column that can never be reached and a question with no answer.
   */
  buildEnabled: boolean;
  /**
   * Watch that channel in the background and say so when a build lands.
   *
   * Its own switch because this module is not only for a team that ships an
   * app: branches and notes are useful with no build channel at all, and for
   * that team the watcher is pure cost — requests to Apple about nothing, and
   * a permission prompt for a notification that can never arrive.
   */
  buildNotify: boolean;
  /** `owner/repo` → short name to print on cards. */
  repoLabels: Record<string, string>;
  /** `owner/repo` → one of {@link REPO_COLORS}. */
  repoColors: Record<string, string>;
  /** The pipeline, which is also the board's columns. */
  stages: StageConfig[];
}

/**
 * The same settings as the browser is allowed to see.
 *
 * The token becomes a yes/no rather than a masked string: this screen cannot
 * edit it — that happens on the Settings page, alongside the Jira token — so
 * the only thing it needs to convey is whether the scan can run at all.
 */
export interface GitHubConfigView extends Omit<
  GitHubConfig,
  "token" | "stages"
> {
  hasToken: boolean;
  /** Apps iOS publish holds credentials for — names only, never the keys. */
  ascApps: string[];
}

/**
 * What a scan proposes to do with one branch.
 *
 * `conflict` is kept separate from `fill` on purpose: overwriting a branch name
 * the user typed by hand is the one edit here that destroys information, so it
 * is surfaced for a decision rather than folded into the happy path.
 */
export type PlanAction = "create" | "fill" | "conflict" | "match";

export interface PlanRow {
  branch: RemoteBranch;
  issueKey: string;
  action: PlanAction;
  /** Card this branch resolved to, when one exists. */
  noteId: number | null;
  /** Branch currently on that card — the losing side of a conflict. */
  currentBranch: string;
  currentStage: string;
  /** Stage this row would set. '' = leave the card where it is. */
  stage: string;
  /** Every ticket the branch names, primary first. */
  issueKeys: string[];
  /** Title the card would get, when creating one. */
  title: string;
  /** How far the branch is from each environment. */
  envState: EnvState;
  /** Branch that carried the work in, when it was not this one. */
  landedVia: string;
  /**
   * One entry per repository the ticket touches, least advanced first — the
   * whole GitHub half of what this row would store.
   */
  sides: CardSide[];
}

/** `repo#nhánh` của mọi nửa mà một hàng quét sẽ ghi lên card. */
function rowBranches(r: PlanRow): Set<string> {
  const out = new Set<string>([`${r.branch.repo}#${r.branch.name}`]);
  for (const x of r.sides) if (x.repo && x.branch.trim()) out.add(`${x.repo}#${x.branch.trim()}`);
  return out;
}

/**
 * Một nhánh, một hàng.
 *
 * Phép quét nhận ra một nhánh theo hai đường — theo mã Jira trong tên nhánh,
 * và theo `repo#nhánh` mà một card không có mã chính đang trỏ tới — và hai
 * đường đó có thể cùng ra một nhánh. Thật, 03/12/2026:
 * `ctalk/feature/VT-6444_missing-messages` có ở cả iOS lẫn SDK, ra một hàng
 * theo mã (nửa đầu iOS) và một hàng theo nhánh (nửa đầu SDK). Lúc chưa có card
 * nào, cả hai đều "tạo mới", nên bảng có hai card cho cùng một nhánh. Từ đó
 * cả hai hàng cùng trỏ vào một card, còn card kia không bao giờ được cập nhật.
 *
 * Hai hàng là một khi cùng trỏ một card, hoặc chung ít nhất một `repo#nhánh`.
 * Giữ hàng có việc để làm (không phải "match") và nhiều nửa hơn; hàng giữ lại
 * nhận `noteId` và mã chính của hàng bị bỏ nếu nó chưa có.
 */
export function dedupePlanRows(rows: PlanRow[]): PlanRow[] {
  const kept: { row: PlanRow; branches: Set<string> }[] = [];
  const score = (r: PlanRow) => (r.action === "match" ? 0 : 1000) + r.sides.length;
  for (const row of rows) {
    const branches = rowBranches(row);
    const twin = kept.find(
      (k) =>
        (row.noteId !== null && k.row.noteId === row.noteId) ||
        [...branches].some((b) => k.branches.has(b)),
    );
    if (!twin) {
      kept.push({ row, branches });
      continue;
    }
    const [win, lose] = score(row) > score(twin.row) ? [row, twin.row] : [twin.row, row];
    const noteId = win.noteId ?? lose.noteId;
    twin.row = {
      ...win,
      noteId,
      issueKey: win.issueKey || lose.issueKey,
      issueKeys: [...new Set([...win.issueKeys, ...lose.issueKeys])],
      // Đã có card để ghi vào thì không còn là "tạo mới".
      action: win.action === "create" && noteId !== null ? "fill" : win.action,
    };
    for (const b of branches) twin.branches.add(b);
  }
  return kept.map((k) => k.row);
}

export function planSummary(rows: PlanRow[]): string {
  const n = (a: PlanAction) => rows.filter((r) => r.action === a).length;
  const parts = [
    n("create") && `${n("create")} tạo mới`,
    n("fill") && `${n("fill")} cập nhật`,
    n("conflict") && `${n("conflict")} khác nhánh`,
    n("match") && `${n("match")} đã khớp`,
  ].filter(Boolean);
  return `${rows.length} nhánh${parts.length ? ` · ${parts.join(" · ")}` : ""}`;
}

/**
 * Card này có gì sẽ mất đi nếu gỡ khỏi bảng không.
 *
 * Bảng là chỗ nhìn việc, không phải chỗ việc xảy ra — gỡ card không đụng nhánh
 * trên GitHub lẫn ticket trên Jira. Thứ duy nhất mất được là những gì người
 * dùng tự gõ hoặc tự ghim vào card, nên đó là thứ duy nhất phải hỏi trước khi
 * gỡ tự động.
 *
 * Bản build cũng tính: nó là lời khai đã đối chiếu với App Store Connect, đắt
 * và không dựng lại được từ git.
 */
export function cardIsEmpty(card: {
  body: string;
  builds: unknown[];
  githubPinned: boolean;
  sides: Array<{ prs: unknown[]; pinned?: boolean }>;
}): boolean {
  if (card.body.trim()) return false;
  if (card.builds.length) return false;
  if (card.githubPinned) return false;
  return card.sides.every((s) => !s.prs.length && !s.pinned);
}

/**
 * Card đang **đổi tên nhánh**, chứ không phải card đã chết.
 *
 * Phân biệt được bằng ba câu hỏi, và câu thứ ba là câu từng thiếu:
 *
 *  1. không ghim — ghim là quyết định tay, chỉ người gỡ được;
 *  2. mọi nửa của card đều biến mất ở cả GitHub lẫn clone — phép kiểm do người
 *     gọi đưa vào, vì chỉ phép quét biết nó vừa đọc được những gì;
 *  3. **card định danh bằng ticket**, tức `issueKey` không rỗng. Card có
 *     `issueKey` rỗng được định danh bằng chính cái nhánh nó trỏ vào, nên nhánh
 *     mất là card xong — không có "tên mới" nào để trỏ sang. Đổi tên một nhánh
 *     không mã thì khoá nhóm đổi theo, phép tra không ra card nào, và nhánh mới
 *     đi đường tạo-card chứ không bao giờ qua đây; đường này chỉ còn tới được
 *     khi một nhánh **khác** tình cờ cũng đánh vần ra cái mã mà card đang giữ.
 *
 * Đo trên card 69: nhánh `ctalk/task/resolve_VT-4279_ctalk-develop` merge xong
 * bị xoá trên remote, và luật này — hồi chưa có (3) — trỏ card sang
 * `ctalk/feature/VT-4279`: nhánh của một card khác, đang sống, chưa bao giờ là
 * của nó. Nhánh resolve bị xoá thì card resolve phải vỡ theo, chứ không đi
 * chiếm một nhánh còn sống cùng mang mã đó — mà ở team này thì lúc nào cũng có
 * đúng một nhánh như vậy: chính nhánh gốc mà nhánh resolve sinh ra để phục vụ.
 */
export function isRenamedCard<S extends { repo: string; branch: string }>(
  card: { issueKey: string; githubPinned: boolean; sides: S[] },
  vanished: (side: S) => boolean,
): boolean {
  if (card.githubPinned || !card.issueKey.trim()) return false;
  const owned = card.sides.filter((s) => s.repo && s.branch.trim());
  return owned.length > 0 && owned.every(vanished);
}

/**
 * Card phép quét được phép gỡ hẳn khỏi bảng.
 *
 * Ba điều kiện, viết ở một chỗ vì thứ tự giữa chúng mới là phần dễ sai:
 *
 *  1. mọi nửa của card đều biến mất — phép kiểm do người gọi đưa vào, và nó
 *     phải là phép kiểm hỏi **cả GitHub lẫn clone**, không phải chỉ GitHub;
 *  2. card không mang gì để mất — {@link cardIsEmpty};
 *  3. **không có nhánh nào đang thay chỗ nó**. Đây là điều kiện hay bị bỏ quên:
 *     đổi tên nhánh làm nhánh cũ biến mất ở cả hai nơi, nên nếu chỉ xét (1) và
 *     (2) thì card bị xoá đúng vào lúc phép quét vừa tìm ra nhánh mới cho nó —
 *     mất cột, mất lịch sử, rồi lần quét sau dựng lại một card trắng.
 */
export function dropCards<
  S extends {
    repo: string;
    branch: string;
    prs: unknown[];
    pinned?: boolean;
    localOnly: boolean;
    localPath: string;
  },
  T extends {
    id: number;
    body: string;
    builds: unknown[];
    githubPinned: boolean;
    sides: S[];
  },
>(cards: readonly T[], vanished: (side: S) => boolean, repointed: ReadonlySet<number>): T[] {
  return cards.filter((c) => {
    if (repointed.has(c.id)) return false;
    const owned = c.sides.filter((s) => s.repo && s.branch.trim());
    return owned.length > 0 && owned.every(vanished) && cardIsEmpty(c);
  });
}

/**
 * Danh sách ticket của card sau khi nhánh đổi tên.
 *
 * Luật thường là **chỉ thêm, không bớt** — phép quét không được phép xoá một
 * mã ai đó tự gõ vào, và một PR sửa hai ticket thì ticket thứ hai thường không
 * nằm trong tên nhánh. Nhưng đổi tên nhánh là đúng ca luật đó sai: card học
 * `VT-3762` **từ chính tên nhánh cũ** `…VT-3825_VT-3762`, nhánh mới
 * `…VT-3825` không còn đánh vần nó nữa, mà card vẫn link hai ticket.
 *
 * Phân biệt được mà không cần lưu thêm gì: mã nào tên nhánh **cũ** đánh vần ra
 * mà tên nhánh **mới** không, mã đó đến từ tên nhánh — bỏ. Mọi mã còn lại là
 * của người dùng hoặc của nửa còn lại, và được giữ nguyên.
 */
export function keysAfterRename(
  stored: readonly string[],
  spelledBefore: readonly string[],
  spelledNow: readonly string[],
): string[] {
  const before = new Set(spelledBefore);
  const now = new Set(spelledNow);
  const out = stored.filter((k) => !(before.has(k) && !now.has(k)));
  for (const k of spelledNow) if (!out.includes(k)) out.push(k);
  return out;
}
