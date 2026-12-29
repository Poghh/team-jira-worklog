/**
 * What the Coding module may do, as allowlists — the rules the user set:
 *
 *   - The agent edits files in its task's worktree, builds and runs tests. It
 *     never commits, pushes, or touches branches: those commands are denied by
 *     name, and its environment has push pointed nowhere.
 *   - The app commits and pushes, and only after the user clicked to approve:
 *     the actions call these checks right before running git. A push goes to
 *     the task's own branch on origin, never forced, never to a shared branch.
 *
 * Pure and free of server imports so tests/coding-guard.mts can hold it to its word.
 */

export class ForbiddenAction extends Error {}

/* ── Git run by the app ────────────────────────────────────────────────── */

/** Branches nobody's task may push to, whatever the rules say about names. */
export const SHARED_BRANCHES = ['master', 'main', 'staging', 'develop', 'ctalk/develop']

/** The only branches this module may create, commit to or push: the user's rule. */
export const COMMIT_PREFIX = 'ctalk/task/'

/**
 * Branch prefixes a repo's task branches may use: always ctalk/, plus the
 * repo's own when the user set one (iOS Classic: none → task/<KEY>…). Only
 * the task/ form under them — never feature/, develop, master…
 */
export function taskPrefixes(repoPrefix = 'ctalk/'): string[] {
  const p = repoPrefix.trim()
  return [...new Set(['ctalk/', p])]
}

/** <prefix>task/<KEY> or <prefix>task/<KEY>_<desc> — the work always starts with a task key (VT-123); prefix ctalk/ unless the repo allows its own. */
export function isTaskBranch(ref: string, prefixes: string[] = ['ctalk/']): boolean {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^(?:${prefixes.map(esc).join('|')})task/[A-Z][A-Z0-9]+-\\d+(_[A-Za-z0-9._-]+)?$`)
  return re.test(ref) && !SHARED_BRANCHES.includes(ref) && !ref.includes('..')
}

/** The environment branches a work's branch is PR'd into, and the suffix a resolve branch names each by (rules §5: «/» → «-»). */
export const RESOLVE_ENVS = ['ctalk/develop', 'develop', 'staging'] as const
export type ResolveEnv = (typeof RESOLVE_ENVS)[number]
const envSuffix = (env: string) => env.replace(/\//g, '-')

/** The environment a resolve branch `<prefix>resolve/<KEY>_<env, / → ->` settles a conflict with ('' when it is not one). */
export function resolveEnvOf(ref: string, prefixes: string[] = ['ctalk/']): ResolveEnv | '' {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`^(?:${prefixes.map(esc).join('|')})resolve/[A-Z][A-Z0-9]+-\\d+_(.+)$`).exec(ref)
  return (m && RESOLVE_ENVS.find((e) => envSuffix(e) === m[1])) || ''
}

/** A branch the module may create, commit to and push: a task branch, or a resolve branch for an environment's conflict. */
export function isAppBranch(ref: string, prefixes?: string[]): boolean {
  return isTaskBranch(ref, prefixes) || Boolean(resolveEnvOf(ref, prefixes))
}

const allowed = (prefixes?: string[]) => (prefixes ?? ['ctalk/']).map((p) => `${p}task/* / ${p}resolve/*`).join(' / ')

// merge-tree: a merge tried in memory (objects only, no ref or file moves) — to tell an environment's conflict before any branch.
const READS = new Set(['rev-parse', 'rev-list', 'for-each-ref', 'status', 'diff', 'log', 'ls-files', 'merge-base', 'show', 'cat-file', 'merge-tree', 'range-diff'])

/** What the user's click allows, carried with each git command. */
export interface CodingApproval {
  commit?: string
  push?: string
  prefixes?: string[]
  amend?: boolean
  /** Syncing a work's branch: `target` rebased onto / merged with `origin/<onto>`, in a detached worktree; pushed back with `lease` (the sha origin had when it started) when rewritten. */
  sync?: SyncApproval
  /** A resolve branch whose PR merged: deleted on the user's click (rule: a resolve branch goes once its conflict is in). */
  drop?: string
  /** Moving to another server (GitHub → GitLab and back): `origin` pointed at this URL, on the user's click. */
  remote?: string
}

/** A remote URL the app may point origin at or list: https (a user name allowed, never a password) / ssh, no spaces, no options. */
export const isRemoteUrl = (u: string) => /^(https:\/\/([\w.-]+@)?[\w.-]+(:\d+)?\/|git@[\w.-]+:|ssh:\/\/[\w.@-]+(:\d+)?\/)[\w./~-]+$/.test(u) && !u.includes('..')

export interface SyncApproval {
  target: string
  onto: string
  /** Push: the sha origin's target must still have (--force-with-lease); none = a plain fast-forward push. */
  lease?: string
  push?: boolean
}

/** Branches everyone builds on: never rebased / pushed by the module. */
const SHARED = new Set(['master', 'main', 'develop', 'staging', 'ctalk/develop', 'cxp/develop'])
export const isSyncTarget = (b: string) => !!b && !SHARED.has(b) && !/^(release|hotfix)\//.test(b) && !b.startsWith('-') && !/\s|\.\.|:|^refs\//.test(b)

/**
 * Syncing a work's branch (feature / bugfix parent, or a task from its parent), in a detached worktree made for it:
 * rebase onto (or merge) `origin/<onto>`, settle conflicts, then push `HEAD` to the branch — with
 * `--force-with-lease=<branch>:<the sha it started from>` after a rebase. Never plain --force, never a shared branch.
 */
function assertSyncGit(args: string[], a: SyncApproval) {
  const [cmd] = args
  const rest = args.slice(1)
  if (!isSyncTarget(a.target)) throw new ForbiddenAction(`Chặn đồng bộ nhánh "${a.target}" — nhánh chung, không rebase / push đè.`)
  if (!a.onto || a.onto === a.target || /\s|\.\.|^-/.test(a.onto)) throw new ForbiddenAction(`Chặn đồng bộ từ "${a.onto}".`)
  const from = `refs/remotes/origin/${a.onto}`
  if (cmd === 'rebase') {
    if (rest.length === 1 && (rest[0] === '--continue' || rest[0] === '--skip' || rest[0] === '--abort' || rest[0] === from)) return
    throw new ForbiddenAction(`Chặn "git rebase" ngoài dạng "${from}" / "--continue" / "--skip" / "--abort".`)
  }
  if (cmd === 'merge') {
    if (rest.length === 1 && rest[0] === '--abort') return
    if (rest.length === 3 && rest[0] === '--no-commit' && rest[1] === '--no-ff' && rest[2] === from) return
    throw new ForbiddenAction(`Chặn "git merge" ngoài dạng "--no-commit --no-ff ${from}" / "--abort".`)
  }
  if (cmd === 'add') {
    if (rest[0] === '--' && rest.length >= 2) return
    throw new ForbiddenAction('Chặn "git add" không liệt kê file.')
  }
  if (cmd === 'commit') {
    if (rest.length === 2 && rest[0] === '-F') return
    throw new ForbiddenAction('Chặn "git commit" ngoài dạng "-F <file message>".')
  }
  if (cmd === 'push') {
    if (!a.push) throw new ForbiddenAction('Chặn "git push" — chỉ chạy khi bạn duyệt.')
    const ref = `HEAD:refs/heads/${a.target}`
    if (a.lease) {
      if (!/^[0-9a-f]{40}$/.test(a.lease)) throw new ForbiddenAction('Chặn push đè không rõ bản gốc.')
      if (rest.length === 3 && rest[0] === `--force-with-lease=refs/heads/${a.target}:${a.lease}` && rest[1] === 'origin' && rest[2] === ref) return
    } else if (rest.length === 2 && rest[0] === 'origin' && rest[1] === ref) return
    throw new ForbiddenAction(`Chặn "git push" ngoài dạng push ${a.lease ? '--force-with-lease ' : ''}HEAD lên "${a.target}".`)
  }
  throw new ForbiddenAction(`Chặn lệnh git "${cmd}" khi đồng bộ nhánh.`)
}

/**
 * Every git command the app runs for this module. `approved` is set only by
 * the commit / push actions the user clicked; everything else is reads,
 * fetches into remote-tracking refs, and worktrees.
 */
export function assertCodingGit(args: string[], approved: CodingApproval = {}) {
  const [cmd, sub] = args
  if (READS.has(cmd)) return
  // Bringing new code into a work's branch (rules §2), on the user's click: its own rules, nothing else passes them.
  if (approved.sync) return assertSyncGit(args, approved.sync)
  if (approved.drop) {
    if (!resolveEnvOf(approved.drop, approved.prefixes)) throw new ForbiddenAction(`Chặn xoá nhánh "${approved.drop}" — chỉ xoá nhánh ${(approved.prefixes ?? ['ctalk/']).map((p) => `${p}resolve/*`).join(' / ')}.`)
    if (cmd === 'branch' && args.length === 3 && args[1] === '-D' && args[2] === approved.drop) return
    if (cmd === 'push' && args.length === 4 && args[1] === 'origin' && args[2] === '--delete' && args[3] === `refs/heads/${approved.drop}`) return
    throw new ForbiddenAction(`Chặn lệnh git "${cmd}" khi xoá nhánh resolve.`)
  }
  // Moving servers: what a URL has (heads only, read), what origin is, and origin re-pointed on the user's click.
  if (cmd === 'ls-remote') {
    if (args.length === 3 && args[1] === '--heads' && isRemoteUrl(args[2])) return
    throw new ForbiddenAction('Chặn "git ls-remote" ngoài dạng "--heads <url>".')
  }
  if (cmd === 'remote') {
    if (args.length === 3 && sub === 'get-url' && args[2] === 'origin') return
    if (sub === 'set-url') {
      if (approved.remote && isRemoteUrl(approved.remote) && args.length === 4 && args[2] === 'origin' && args[3] === approved.remote) return
      throw new ForbiddenAction('Chặn "git remote set-url" — chỉ đổi origin sang URL bạn duyệt.')
    }
    throw new ForbiddenAction(`Chặn "git remote ${sub}".`)
  }
  if (cmd === 'config') {
    if (args.length === 3 && args[1] === '--get' && ['user.name', 'user.email'].includes(args[2])) return
    throw new ForbiddenAction('Chặn "git config" — chỉ được đọc user.name / user.email.')
  }
  if (cmd === 'fetch') {
    for (const a of args.slice(1)) {
      if (a === 'origin' || a === '--prune' || a === '--quiet') continue
      const dst = a.split(':')[1]
      if (!dst || !dst.startsWith('refs/remotes/origin/')) throw new ForbiddenAction(`Chặn fetch vào "${dst ?? a}".`)
    }
    return
  }
  if (cmd === 'worktree') {
    if (sub === 'prune' || sub === 'list') return
    if (sub === 'remove') return
    if (sub === 'add') {
      // `add [-b <task branch>] <dir> <start>` — a new branch only for a task.
      const b = args.indexOf('-b')
      if (b >= 0 && !isAppBranch(args[b + 1] ?? '', approved.prefixes)) throw new ForbiddenAction(`Chặn tạo nhánh "${args[b + 1]}" — chỉ được tạo nhánh ${allowed(approved.prefixes)} (<MÃ-TASK>).`)
      if (args.includes('-B') || args.includes('--force') || args.includes('-f')) throw new ForbiddenAction('Chặn "worktree add" có ép buộc.')
      return
    }
    throw new ForbiddenAction(`Chặn "git worktree ${sub}".`)
  }
  if (cmd === 'add') {
    // Exactly the files the user approved, after `--`.
    if (!approved.commit) throw new ForbiddenAction('Chặn "git add" — chỉ chạy khi bạn duyệt commit.')
    if (!isAppBranch(approved.commit, approved.prefixes)) throw new ForbiddenAction(`Chặn commit vào "${approved.commit}" — chỉ commit vào nhánh ${allowed(approved.prefixes)}.`)
    const dd = args.indexOf('--')
    if (dd !== 1 || args.length < 3) throw new ForbiddenAction('Chặn "git add" không liệt kê file.')
    return
  }
  if (cmd === 'commit') {
    if (!approved.commit) throw new ForbiddenAction('Chặn "git commit" — chỉ chạy khi bạn duyệt.')
    if (!isAppBranch(approved.commit, approved.prefixes)) throw new ForbiddenAction(`Chặn commit vào "${approved.commit}" — chỉ commit vào nhánh ${allowed(approved.prefixes)}.`)
    const rest = args.slice(1)
    if (rest.length === 2 && rest[0] === '-F') return
    // Folding into the last commit: only when the user chose it and that commit is on no remote (checked by commitFiles).
    if (approved.amend && rest.length === 3 && rest[0] === '--amend' && rest[1] === '-F') return
    throw new ForbiddenAction('Chặn "git commit" ngoài dạng "-F <file message>" (hoặc "--amend -F" khi bạn chọn gộp).')
  }
  if (cmd === 'cherry-pick') {
    // The user's click "Lấy code mockup": the approved UI-mockup commits onto the task's own branch (-x keeps where they came from).
    if (!approved.commit) throw new ForbiddenAction('Chặn "git cherry-pick" — chỉ chạy khi bạn duyệt.')
    if (!isAppBranch(approved.commit, approved.prefixes)) throw new ForbiddenAction(`Chặn cherry-pick vào "${approved.commit}" — chỉ vào nhánh ${allowed(approved.prefixes)}.`)
    const rest = args.slice(1)
    if (rest.length === 1 && rest[0] === '--abort') return
    if (!(rest.length >= 2 && rest[0] === '-x' && rest.slice(1).every((a) => /^[0-9a-f]{7,40}$/.test(a)))) throw new ForbiddenAction('Chặn "git cherry-pick" ngoài dạng "-x <sha>…" / "--abort".')
    return
  }
  if (cmd === 'merge' && !resolveEnvOf(approved.commit ?? '', approved.prefixes)) {
    // The user's click «Kéo về»: commits pushed to the task's branch from elsewhere, taken into its worktree. Forward only.
    if (!approved.commit) throw new ForbiddenAction('Chặn "git merge" — chỉ chạy khi bạn bấm.')
    if (!isTaskBranch(approved.commit, approved.prefixes)) throw new ForbiddenAction(`Chặn merge vào "${approved.commit}" — chỉ nhánh ${allowed(approved.prefixes)}.`)
    if (!(args.length === 3 && args[1] === '--ff-only' && args[2] === `refs/remotes/origin/${approved.commit}`)) throw new ForbiddenAction('Chặn "git merge" ngoài dạng "--ff-only refs/remotes/origin/<nhánh task>".')
    return
  }
  if (cmd === 'reset') {
    // The user's click «Đưa worktree về bản origin»: the task branch rebased on another machine and force-pushed — the
    // worktree's own copy moved to exactly what origin has. Nothing else: no other ref, no soft / mixed reset.
    if (!approved.commit) throw new ForbiddenAction('Chặn "git reset" — chỉ chạy khi bạn bấm đưa worktree về bản origin.')
    if (!isAppBranch(approved.commit, approved.prefixes)) throw new ForbiddenAction(`Chặn reset "${approved.commit}" — chỉ nhánh ${allowed(approved.prefixes)}.`)
    if (!(args.length === 3 && args[1] === '--hard' && args[2] === `refs/remotes/origin/${approved.commit}`)) throw new ForbiddenAction('Chặn "git reset" ngoài dạng "--hard refs/remotes/origin/<nhánh task>".')
    return
  }
  if (cmd === 'merge') {
    // A resolve branch only: the environment merged in, left uncommitted for the agent to settle (rules §5), or that
    // attempt dropped. The merge commit itself goes through the approved «git commit -F».
    const env = resolveEnvOf(approved.commit ?? '', approved.prefixes)
    const rest = args.slice(1)
    if (rest.length === 1 && rest[0] === '--abort') return
    if (!(rest.length === 3 && rest[0] === '--no-commit' && rest[1] === '--no-ff' && rest[2] === `refs/remotes/origin/${env}`)) throw new ForbiddenAction(`Chặn "git merge" ngoài dạng "--no-commit --no-ff refs/remotes/origin/${env}" / "--abort".`)
    return
  }
  if (cmd === 'push') {
    if (!approved.push) throw new ForbiddenAction('Chặn "git push" — chỉ chạy khi bạn duyệt.')
    // push -u origin <branch>:<branch> — the approved branch, nothing else.
    const want = `${approved.push}:refs/heads/${approved.push}`
    if (!(args.length === 4 && args[1] === '-u' && args[2] === 'origin' && args[3] === want)) throw new ForbiddenAction('Chặn "git push" ngoài dạng push nhánh task lên origin.')
    if (!isAppBranch(approved.push, approved.prefixes)) throw new ForbiddenAction(`Chặn push lên "${approved.push}" — chỉ push nhánh ${allowed(approved.prefixes)}.`)
    return
  }
  throw new ForbiddenAction(`Chặn lệnh git "${cmd}".`)
}

/* ── Claude, coding in the worktree ────────────────────────────────────── */

export const AGENT_ALLOWED_TOOLS = [
  'Read',
  'Grep',
  'Glob',
  'Edit',
  'MultiEdit',
  'Write',
  'TodoWrite',
  'Bash(xcodebuild:*)',
  // Regenerating the Xcode project from project.yml (XcodeGen repos, e.g. resolving a project.pbxproj conflict).
  'Bash(xcodegen generate:*)',
  'Bash(xcrun simctl list:*)',
  // Its own extra simulators only (an iPad…): named «Agent …», never the user's.
  'Bash(xcrun simctl create "Agent:*)',
  "Bash(xcrun simctl create 'Agent:*)",
  'Bash(swiftformat:*)',
  'Bash(swiftlint:*)',
  'Bash(swift build:*)',
  'Bash(swift test:*)',
  'Bash(swiftc:*)',
  // The Lite SDK is Rust.
  'Bash(cargo build:*)',
  'Bash(cargo test:*)',
  'Bash(cargo check:*)',
  'Bash(cargo clippy:*)',
  'Bash(cargo fmt:*)',
  // The repo's pinned nightly rustfmt (CI style check): `rustup run nightly-… cargo fmt …` only.
  'Bash(rustup run nightly-* cargo fmt:*)',
  'Bash(git status:*)',
  'Bash(git diff:*)',
  'Bash(git log:*)',
  'Bash(git show:*)',
  'Bash(git ls-files:*)',
  'Bash(git grep:*)',
  'Bash(git blame:*)',
  'Bash(ls:*)',
]

export const AGENT_DISALLOWED_TOOLS = [
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  ...[
    'git push',
    'git commit',
    'git add',
    'git rm',
    'git mv',
    'git reset',
    'git checkout',
    'git switch',
    'git restore',
    'git branch',
    'git tag',
    'git merge',
    'git rebase',
    'git pull',
    'git fetch',
    'git remote',
    'git config',
    'git worktree',
    'git update-ref',
    'git clean',
    'git stash',
    'git cherry-pick',
    'git revert',
    'git am',
    'git apply',
    'gh',
    'curl',
    'wget',
    'ssh',
    'scp',
    'rm',
    'mv',
    'cp',
  ].map((c) => `Bash(${c}:*)`),
]

/** An investigation reads and runs existing tests; it edits nothing. */
export const INVESTIGATE_ALLOWED_TOOLS = AGENT_ALLOWED_TOOLS.filter((t) => !['Edit', 'MultiEdit', 'Write'].includes(t))
export const INVESTIGATE_DISALLOWED_TOOLS = ['Edit', 'MultiEdit', 'Write', ...AGENT_DISALLOWED_TOOLS]

/** The repo's own .claude settings, hooks and .mcp.json are ignored; anything not allowed is refused, never prompted. */
export const AGENT_FLAGS = ['--setting-sources', 'user', '--strict-mcp-config', '--permission-mode', 'dontAsk']

const SECRET_ENV = ['GITHUB_TOKEN', 'GH_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_PAT', 'GITLAB_TOKEN', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT']

/**
 * The agent's environment: no tokens, and pushing pointed at nowhere. Fetching
 * still works — xcodebuild resolves Swift packages over git.
 */
export function agentEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  for (const k of SECRET_ENV) delete env[k]
  for (const k of Object.keys(env)) if (k.startsWith('GIT_CONFIG_')) delete env[k]
  const config: Array<[string, string]> = [
    ['remote.origin.pushurl', 'https://push-disabled.invalid/'],
    ['core.hooksPath', '/dev/null'],
  ]
  env.GIT_CONFIG_COUNT = String(config.length)
  config.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k
    env[`GIT_CONFIG_VALUE_${i}`] = v
  })
  env.GIT_TERMINAL_PROMPT = '0'
  // The CLI stops a turn at 64k output tokens by default (thinking included); a long document returned
  // in one structured answer runs past that. The current models take up to 128k.
  env.CLAUDE_CODE_MAX_OUTPUT_TOKENS ||= '128000'
  return env
}

/* ── Commit messages ───────────────────────────────────────────────────── */

const TRAILER = /^\s*(co-authored-by|signed-off-by|generated-by|assisted-by)\s*:/i
const AI_MARK = /(generated with|created with|written by|made with)\s+\[?(claude|ai|copilot|chatgpt)|🤖|claude\.(ai|com)|anthropic/i

/**
 * The message exactly as the user's own commit would read: no co-author or
 * sign-off trailers, no "generated with" lines, trailing blank lines gone.
 */
export function cleanCommitMessage(raw: string): string {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) => !TRAILER.test(l) && !AI_MARK.test(l))
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  while (lines.length && !lines[0].trim()) lines.shift()
  return lines.join('\n')
}

/** Something that looks like a secret in an added line: token, key, password literal. */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'],
  [/\bsk-[A-Za-z0-9-]{20,}/, 'API key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS key'],
  [/\bxox[abpr]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/(password|passwd|secret|api[_-]?key)\s*[:=]\s*["'][^"'\s]{8,}["']/i, 'mật khẩu / key viết thẳng'],
]

export function secretsIn(diff: string): Array<{ file: string; kind: string; line: string }> {
  const out: Array<{ file: string; kind: string; line: string }> = []
  let file = ''
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) file = l.replace(/^\+\+\+ (b\/)?/, '')
    if (!l.startsWith('+') || l.startsWith('+++')) continue
    for (const [re, kind] of SECRET_PATTERNS) {
      if (re.test(l)) {
        out.push({ file, kind, line: l.slice(1, 160).trim() })
        break
      }
    }
  }
  return out
}

/* ── Confluence (documents) ────────────────────────────────────────────── */

/**
 * Reads anywhere under /wiki. Writes only two, and only with the user's
 * click: create one page (POST /wiki/api/v2/pages), or replace the body of
 * the one page the user confirmed (PUT /wiki/api/v2/pages/<that id>) — the
 * PUT carries the version it expects, so Confluence itself refuses it if
 * anyone saved the page in between. No DELETE, no moves, no attachments,
 * no comments, no labels.
 */
export function assertCodingConfluence(method: string, pathname: string, approved: { create?: boolean; update?: string } = {}) {
  const bare = pathname.split('?')[0]
  if (!bare.startsWith('/wiki/')) throw new ForbiddenAction(`Chặn: ${bare} không phải Confluence.`)
  if (method === 'GET') return
  if (method === 'POST' && bare === '/wiki/api/v2/pages') {
    if (!approved.create) throw new ForbiddenAction('Chặn tạo trang Confluence — chỉ khi bạn xác nhận.')
    return
  }
  // The document's own images, attached to the page being published (create-or-update by file name).
  const att = /^\/wiki\/rest\/api\/content\/(\d+)\/child\/attachment$/.exec(bare)
  if (method === 'PUT' && att) {
    if (!approved.update || approved.update !== att[1]) throw new ForbiddenAction('Chặn đính kèm file — chỉ vào trang bạn vừa xác nhận đăng.')
    return
  }
  const put = /^\/wiki\/api\/v2\/pages\/(\d+)$/.exec(bare)
  if (method === 'PUT' && put) {
    if (!approved.update || approved.update !== put[1]) throw new ForbiddenAction('Chặn sửa trang Confluence — chỉ trang bạn vừa xác nhận.')
    return
  }
  throw new ForbiddenAction(`Chặn: ${method} ${bare} không được phép (chỉ tạo / cập nhật trang tài liệu khi bạn xác nhận).`)
}
