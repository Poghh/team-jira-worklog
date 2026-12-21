import "server-only";

import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";

import * as schema from "./schema";

const DB_DIR = path.join(process.cwd(), "data");
const DB_PATH = path.join(DB_DIR, "app.db");

/**
 * Tables are created here rather than through drizzle-kit migrations: this is a
 * single-user local app, and a migration folder would be ceremony without
 * payoff. Every statement is IF NOT EXISTS so this is safe to run on every boot.
 */
const CREATE_TABLES = `
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS prefixes (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  label    TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS prefixes_label_idx ON prefixes (label);

CREATE TABLE IF NOT EXISTS drafts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  idea          TEXT NOT NULL DEFAULT '',
  title         TEXT NOT NULL DEFAULT '',
  description   TEXT NOT NULL DEFAULT '',
  dod           TEXT NOT NULL DEFAULT '',
  prefixes      TEXT NOT NULL DEFAULT '[]',
  issue_type_id TEXT,
  parent_key    TEXT,
  sprint_id     INTEGER,
  story_points  INTEGER,
  start_date    TEXT,
  due_date      TEXT,
  created_at    INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at    INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS task_batches (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL DEFAULT '',
  items      TEXT NOT NULL DEFAULT '[]',
  settings   TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS task_templates (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  title         TEXT NOT NULL DEFAULT '',
  description   TEXT NOT NULL DEFAULT '',
  dod           TEXT NOT NULL DEFAULT '',
  prefixes      TEXT NOT NULL DEFAULT '[]',
  issue_type_id TEXT,
  story_points  INTEGER,
  use_count     INTEGER NOT NULL DEFAULT 0,
  last_used_at  INTEGER,
  created_at    INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS days_off (
  date       TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS jql_presets (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  name     TEXT NOT NULL,
  jql      TEXT NOT NULL,
  builtin  INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS report_templates (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  body       TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS jira_meta_cache (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  scope      TEXT NOT NULL,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  fetched_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS jira_meta_scope_key_idx ON jira_meta_cache (scope, key);

CREATE TABLE IF NOT EXISTS report_history (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  report_date TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS report_history_date_idx ON report_history (report_date);

CREATE TABLE IF NOT EXISTS module_state (
  module_id  TEXT PRIMARY KEY,
  enabled    INTEGER NOT NULL DEFAULT 0,
  enabled_at INTEGER
);

CREATE TABLE IF NOT EXISTS progress_reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  member      TEXT NOT NULL DEFAULT '',
  report_date TEXT NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at  INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS progress_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id  INTEGER NOT NULL REFERENCES progress_reports(id) ON DELETE CASCADE,
  prefix     TEXT NOT NULL DEFAULT '',
  feature    TEXT NOT NULL DEFAULT '',
  document   TEXT NOT NULL DEFAULT '',
  implement  TEXT NOT NULL DEFAULT '',
  fix        TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS progress_items_report_idx ON progress_items (report_id);

CREATE TABLE IF NOT EXISTS ios_publish_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  app_name     TEXT NOT NULL,
  build_number TEXT NOT NULL,
  group_name   TEXT NOT NULL DEFAULT '',
  state        TEXT NOT NULL DEFAULT '',
  ok           INTEGER NOT NULL DEFAULT 0,
  message      TEXT NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS task_notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_key  TEXT NOT NULL DEFAULT '',
  issue_keys TEXT NOT NULL DEFAULT '',
  title      TEXT NOT NULL DEFAULT '',
  branch     TEXT NOT NULL DEFAULT '',
  stage      TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  repo               TEXT NOT NULL DEFAULT '',
  pr_number          INTEGER,
  pr_url             TEXT NOT NULL DEFAULT '',
  pr_state           TEXT NOT NULL DEFAULT '',
  pr_base            TEXT NOT NULL DEFAULT '',
  prs                TEXT NOT NULL DEFAULT '',
  sides              TEXT NOT NULL DEFAULT '',
  branch_updated_at  INTEGER,
  env_state          TEXT NOT NULL DEFAULT '',
  landed_via         TEXT NOT NULL DEFAULT '',
  branch_gone        INTEGER NOT NULL DEFAULT 0,
  github_pinned      INTEGER NOT NULL DEFAULT 0,
  local_ahead        INTEGER NOT NULL DEFAULT 0,
  local_only         INTEGER NOT NULL DEFAULT 0,
  local_path         TEXT NOT NULL DEFAULT '',
  jira_url           TEXT NOT NULL DEFAULT '',
  jira_urls          TEXT NOT NULL DEFAULT '',
  build              TEXT NOT NULL DEFAULT '',
  build_branch       TEXT NOT NULL DEFAULT '',
  build_at           INTEGER NOT NULL DEFAULT 0,
  builds             TEXT NOT NULL DEFAULT '',
  merged_into        TEXT NOT NULL DEFAULT '',
  child_builds       TEXT NOT NULL DEFAULT '',
  synced_at          INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS task_notes_stage_idx ON task_notes (stage);
-- Partial: one card per Jira issue, but any number of ticketless cards, which
-- all carry issue_key = '' and would collide under a plain unique index.
--
-- Being partial has a consequence worth knowing before writing to this table:
-- an upsert must repeat the predicate — ON CONFLICT(issue_key) WHERE issue_key
-- <> '' DO UPDATE … — or SQLite answers "ON CONFLICT clause does not match any
-- PRIMARY KEY or UNIQUE constraint", which reads like the index is missing
-- rather than merely unmatched. saveTaskNote sidesteps it by looking the row
-- up first.
CREATE UNIQUE INDEX IF NOT EXISTS task_notes_issue_idx
  ON task_notes (issue_key) WHERE issue_key <> '';

CREATE TABLE IF NOT EXISTS release_tasks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id      TEXT NOT NULL DEFAULT '',
  description  TEXT NOT NULL DEFAULT '',
  branch_name  TEXT NOT NULL DEFAULT '',
  sub_tasks    TEXT NOT NULL DEFAULT '[]',
  product      TEXT NOT NULL DEFAULT '',
  team         TEXT NOT NULL DEFAULT '',
  environment  TEXT NOT NULL DEFAULT '',
  build_status TEXT NOT NULL DEFAULT '',
  no_branch    INTEGER NOT NULL DEFAULT 0,
  ref_id       INTEGER,
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at   INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS sdk_release_run (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  version      TEXT NOT NULL DEFAULT '',
  branch       TEXT NOT NULL DEFAULT '',
  commit_sha   TEXT NOT NULL DEFAULT '',
  suffix       TEXT NOT NULL DEFAULT '',
  ordinal      INTEGER NOT NULL DEFAULT 0,
  local_only   INTEGER NOT NULL DEFAULT 0,
  state        TEXT NOT NULL DEFAULT 'running',
  pid          INTEGER NOT NULL DEFAULT 0,
  pgid         INTEGER NOT NULL DEFAULT 0,
  log_path     TEXT NOT NULL DEFAULT '',
  exit_code    INTEGER,
  phase        TEXT NOT NULL DEFAULT '',
  message      TEXT NOT NULL DEFAULT '',
  verified     TEXT NOT NULL DEFAULT '',
  -- The machine's boot time when the row was written. A pid from before the
  -- last reboot may have been handed to an unrelated process since, and
  -- kill(pid, 0) would cheerfully report it alive — so a run that predates the
  -- current boot is "lost" without asking the pid anything.
  boot_at      INTEGER NOT NULL DEFAULT 0,
  started_at   INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  ended_at     INTEGER
);
CREATE INDEX IF NOT EXISTS sdk_release_run_state_idx ON sdk_release_run (state);
-- One release at a time, as a fact of the database rather than a check that can
-- lose a race. Two runs would fight over the same 468 GB cargo target directory
-- and interleave two "git add Package.swift Sources" sequences in the same
-- clone. Partial, so finished rows do not collide with each other.
--
-- Same gotcha as task_notes_issue_idx: an upsert against a partial index has to
-- repeat the predicate, so every write here is a plain UPDATE by id.
CREATE UNIQUE INDEX IF NOT EXISTS sdk_release_run_one_live
  ON sdk_release_run (state) WHERE state = 'running';

CREATE TABLE IF NOT EXISTS release_tasks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id      TEXT NOT NULL DEFAULT '',
  description  TEXT NOT NULL DEFAULT '',
  branch_name  TEXT NOT NULL DEFAULT '',
  sub_tasks    TEXT NOT NULL DEFAULT '[]',
  product      TEXT NOT NULL DEFAULT '',
  team         TEXT NOT NULL DEFAULT '',
  environment  TEXT NOT NULL DEFAULT '',
  build_status TEXT NOT NULL DEFAULT '',
  no_branch    INTEGER NOT NULL DEFAULT 0,
  ref_id       INTEGER,
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at   INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE TABLE IF NOT EXISTS review_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL DEFAULT 'pr',
  repo_id    TEXT NOT NULL DEFAULT '',
  title      TEXT NOT NULL DEFAULT '',
  pr_number  INTEGER,
  base_ref   TEXT NOT NULL DEFAULT '',
  head_ref   TEXT NOT NULL DEFAULT '',
  author     TEXT NOT NULL DEFAULT '',
  url        TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS review_items_status_idx ON review_items (status);

-- Unlike sdk_release_run there is no "one live row" index: reviews run side by
-- side on purpose, each in its own worktree. The ceiling is a setting, enforced
-- by the queue in lib/modules/code-review/runner.ts.
CREATE TABLE IF NOT EXISTS review_rounds (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id       INTEGER NOT NULL,
  round         INTEGER NOT NULL DEFAULT 1,
  state         TEXT NOT NULL DEFAULT 'queued',
  base_sha      TEXT NOT NULL DEFAULT '',
  head_sha      TEXT NOT NULL DEFAULT '',
  prev_head_sha TEXT NOT NULL DEFAULT '',
  docs          TEXT NOT NULL DEFAULT '[]',
  pid           INTEGER NOT NULL DEFAULT 0,
  workdir       TEXT NOT NULL DEFAULT '',
  log_path      TEXT NOT NULL DEFAULT '',
  verdict       TEXT NOT NULL DEFAULT '',
  summary       TEXT NOT NULL DEFAULT '',
  message       TEXT NOT NULL DEFAULT '',
  cost_usd      REAL NOT NULL DEFAULT 0,
  boot_at       INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  started_at    INTEGER,
  ended_at      INTEGER
);
CREATE INDEX IF NOT EXISTS review_rounds_item_idx ON review_rounds (item_id);
CREATE INDEX IF NOT EXISTS review_rounds_state_idx ON review_rounds (state);

CREATE TABLE IF NOT EXISTS review_findings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id      INTEGER NOT NULL,
  item_id       INTEGER NOT NULL,
  prev_id       INTEGER,
  file          TEXT NOT NULL DEFAULT '',
  line          INTEGER,
  end_line      INTEGER,
  location      TEXT NOT NULL DEFAULT '',
  severity      TEXT NOT NULL DEFAULT 'minor',
  category      TEXT NOT NULL DEFAULT '',
  title         TEXT NOT NULL DEFAULT '',
  body          TEXT NOT NULL DEFAULT '',
  snippet       TEXT NOT NULL DEFAULT '',
  snippet_start INTEGER NOT NULL DEFAULT 0,
  in_diff       INTEGER NOT NULL DEFAULT 0,
  origin        TEXT NOT NULL DEFAULT 'new',
  status        TEXT NOT NULL DEFAULT 'open',
  follow_note   TEXT NOT NULL DEFAULT '',
  position      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS review_findings_round_idx ON review_findings (round_id);
CREATE INDEX IF NOT EXISTS review_findings_item_idx ON review_findings (item_id);

-- The reviewer talking to Claude about one round, resuming its session.
CREATE TABLE IF NOT EXISTS review_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id   INTEGER NOT NULL,
  role       TEXT NOT NULL DEFAULT 'user',
  body       TEXT NOT NULL DEFAULT '',
  changes    TEXT NOT NULL DEFAULT '',
  state      TEXT NOT NULL DEFAULT 'done',
  applied    INTEGER NOT NULL DEFAULT 0,
  pid        INTEGER NOT NULL DEFAULT 0,
  workdir    TEXT NOT NULL DEFAULT '',
  log_path   TEXT NOT NULL DEFAULT '',
  message    TEXT NOT NULL DEFAULT '',
  cost_usd   REAL NOT NULL DEFAULT 0,
  boot_at    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  ended_at   INTEGER
);
CREATE INDEX IF NOT EXISTS review_messages_round_idx ON review_messages (round_id);
CREATE TABLE IF NOT EXISTS pr_checks (
  repo       TEXT NOT NULL,
  head       TEXT NOT NULL,
  base       TEXT NOT NULL,
  item       TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS pr_checks_pair_item_idx ON pr_checks (repo, head, base, item);

CREATE TABLE IF NOT EXISTS review_lessons (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id      TEXT NOT NULL,
  text         TEXT NOT NULL,
  source_url   TEXT NOT NULL DEFAULT '',
  source_title TEXT NOT NULL DEFAULT '',
  item_id      INTEGER,
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at   INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS review_lessons_repo_idx ON review_lessons (repo_id);

-- Coding: a feature (Jira key) and its tasks, each coded by an agent in its own worktree.
CREATE TABLE IF NOT EXISTS coding_features (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  jira_key   TEXT NOT NULL,
  title      TEXT NOT NULL DEFAULT '',
  repo_id    TEXT NOT NULL DEFAULT '',
  base_ref   TEXT NOT NULL DEFAULT '',
  folder     TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS coding_tasks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  feature_id INTEGER NOT NULL,
  jira_key   TEXT NOT NULL DEFAULT '',
  title      TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  branch     TEXT NOT NULL DEFAULT '',
  base_ref   TEXT NOT NULL DEFAULT '',
  worktree   TEXT NOT NULL DEFAULT '',
  state      TEXT NOT NULL DEFAULT 'new',
  session_id TEXT NOT NULL DEFAULT '',
  result     TEXT NOT NULL DEFAULT '',
  cost_usd   REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS coding_tasks_feature_idx ON coding_tasks (feature_id);

-- One turn with a task's agent: what the user said, or one agent run (with its log).
CREATE TABLE IF NOT EXISTS coding_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL,
  role       TEXT NOT NULL DEFAULT 'user',
  body       TEXT NOT NULL DEFAULT '',
  state      TEXT NOT NULL DEFAULT 'done',
  result     TEXT NOT NULL DEFAULT '',
  pid        INTEGER NOT NULL DEFAULT 0,
  workdir    TEXT NOT NULL DEFAULT '',
  log_path   TEXT NOT NULL DEFAULT '',
  message    TEXT NOT NULL DEFAULT '',
  cost_usd   REAL NOT NULL DEFAULT 0,
  boot_at    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  ended_at   INTEGER
);
CREATE INDEX IF NOT EXISTS coding_messages_task_idx ON coding_messages (task_id);

CREATE TABLE IF NOT EXISTS coding_discuss (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL,
  role       TEXT NOT NULL DEFAULT 'user',
  body       TEXT NOT NULL DEFAULT '',
  files      TEXT NOT NULL DEFAULT '[]',
  actions    TEXT NOT NULL DEFAULT '[]',
  done       TEXT NOT NULL DEFAULT '{}',
  state      TEXT NOT NULL DEFAULT 'done',
  pid        INTEGER NOT NULL DEFAULT 0,
  workdir    TEXT NOT NULL DEFAULT '',
  log_path   TEXT NOT NULL DEFAULT '',
  message    TEXT NOT NULL DEFAULT '',
  cost_usd   REAL NOT NULL DEFAULT 0,
  model      TEXT NOT NULL DEFAULT '',
  boot_at    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  ended_at   INTEGER
);
CREATE INDEX IF NOT EXISTS coding_discuss_task_idx ON coding_discuss (task_id);
`;

/**
 * Adds a column to an existing table when it is missing. `CREATE TABLE IF NOT
 * EXISTS` never alters a table that already exists, so a new column on an old
 * table needs this. Idempotent — checked against the live schema each boot.
 */
function ensureColumn(
  sqlite: Database.Database,
  table: string,
  column: string,
  ddl: string,
) {
  const cols = (
    sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
    }>
  ).map((c) => c.name);
  if (cols.includes(column)) return;

  try {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  } catch (error) {
    // `next build` collects page data across several worker processes, each
    // opening this database at once. They all read the same "column missing"
    // and all try to add it; the losers get "duplicate column name", which
    // means the column now exists — exactly the goal.
    if (!/duplicate column name/i.test(String(error))) throw error;
  }
}

/**
 * Tạo bảng và thêm cột còn thiếu. Chạy lại bao nhiêu lần cũng được: mọi câu
 * đều `IF NOT EXISTS`, còn `ensureColumn` hỏi trước khi thêm.
 */
function migrate(sqlite: Database.Database) {
  sqlite.exec(CREATE_TABLES);
  ensureColumn(
    sqlite,
    "release_tasks",
    "no_branch",
    "no_branch INTEGER NOT NULL DEFAULT 0",
  );
  ensureColumn(sqlite, "release_tasks", "ref_id", "ref_id INTEGER");
  ensureColumn(sqlite, "task_notes", "prs", "prs TEXT NOT NULL DEFAULT ''");
  // Tự review đọc code từ một clone làm việc, và hồ sơ phải nhớ là clone nào:
  // một repo có nhiều clone, và vòng sau phải soi lại đúng cái vòng trước soi.
  ensureColumn(sqlite, "review_items", "work_path", "work_path TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "task_notes", "builds", "builds TEXT NOT NULL DEFAULT ''");
  // PR task con (bug QC, task) đã merge vào nhánh của card — card chỉ biết mã
  // trong tên nhánh của chính nó, nên không có cột này thì bug đó lọt mất.
  ensureColumn(sqlite, "task_notes", "merged_into", "merged_into TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "task_notes", "child_builds", "child_builds TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "task_notes", "sides", "sides TEXT NOT NULL DEFAULT ''");
  // Bug-fix codes raised after a feature built, each with its own status and
  // the build it went public in; and the build the feature itself went out in.
  ensureColumn(sqlite, "release_tasks", "fixes", "fixes TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(sqlite, "release_tasks", "published_build", "published_build TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "drafts", "start_date", "start_date TEXT");
  ensureColumn(sqlite, "drafts", "due_date", "due_date TEXT");
  // `origin/main` of the swift repo as it stood when the run started. The
  // watcher compares against it to notice somebody else releasing mid-build,
  // which is the one failure that costs the whole forty minutes.
  ensureColumn(
    sqlite,
    "sdk_release_run",
    "main_sha",
    "main_sha TEXT NOT NULL DEFAULT ''",
  );
  // code-review: the GitHub comment a finding was posted as, so replies can be
  // shown under it; and when the reviewer last read an item's discussion.
  ensureColumn(sqlite, "review_findings", "gh_comment_id", "gh_comment_id INTEGER");
  ensureColumn(sqlite, "review_findings", "gh_url", "gh_url TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "review_items", "seen_at", "seen_at INTEGER");
  // The Claude session a round ran in, so the reviewer can keep talking to it.
  ensureColumn(sqlite, "review_rounds", "session_id", "session_id TEXT NOT NULL DEFAULT ''");
  // Linked PRs in other repos (SDK ↔ iOS): wanted on the item, resolved per round.
  ensureColumn(sqlite, "review_items", "links", "links TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(sqlite, "review_rounds", "links", "links TEXT NOT NULL DEFAULT '[]'");
  // How comments address the PR author: {handle, honorific}, '' = not set.
  ensureColumn(sqlite, "review_items", "addressee", "addressee TEXT NOT NULL DEFAULT ''");
  // Which document template (TDD iOS / TDD SDK…) a doc review is held to.
  ensureColumn(sqlite, "review_items", "template_id", "template_id TEXT NOT NULL DEFAULT ''");
  // A later round's follow-up for a finding already on GitHub: the reply
  // Claude drafted for its thread, and whether the reviewer sent it.
  ensureColumn(sqlite, "review_findings", "follow_reply", "follow_reply TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "review_findings", "follow_sent_url", "follow_sent_url TEXT NOT NULL DEFAULT ''");
  // Tests Claude suggests the reviewer run by hand for a code round (never run by the app).
  ensureColumn(sqlite, "review_rounds", "test_plan", "test_plan TEXT NOT NULL DEFAULT '[]'");
  // The branch the round fetched (origin/<ref>), kept per round so the reviewer
  // can check what a doc was compared against even after the item's branch changes.
  ensureColumn(sqlite, "review_rounds", "head_ref", "head_ref TEXT NOT NULL DEFAULT ''");
  // Doc reviews from Confluence: the pasted pages, and where each finding sits /
  // was posted (the comment id and link reuse gh_comment_id / gh_url).
  ensureColumn(sqlite, "review_items", "sources", "sources TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(sqlite, "review_findings", "doc_ref", "doc_ref TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "review_findings", "quote", "quote TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "review_findings", "comment_kind", "comment_kind TEXT NOT NULL DEFAULT ''");
  // PR reviews: Jira tickets read as requirements (Confluence pages reuse `sources`).
  ensureColumn(sqlite, "review_items", "jira", "jira TEXT NOT NULL DEFAULT ''");
  // Tự review: tên nhánh lúc xếp hàng, vì `head_ref` của nó là một sha.
  ensureColumn(sqlite, "review_items", "head_branch", "head_branch TEXT NOT NULL DEFAULT ''");
  // PRs a review followed before the member moved the work to a new one.
  ensureColumn(sqlite, "review_items", "moved_from", "moved_from TEXT NOT NULL DEFAULT '[]'");
  // The reviewer reviewing their own PR: fix-it notes, no posting.
  ensureColumn(sqlite, "review_items", "self_review", "self_review INTEGER NOT NULL DEFAULT 0");
  // A finding someone else already raised on the PR: who, and where.
  ensureColumn(sqlite, "review_findings", "raised_by", "raised_by TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "review_rounds", "claude_account", "claude_account TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "review_messages", "finding_id", "finding_id INTEGER NOT NULL DEFAULT 0");
  ensureColumn(sqlite, "review_messages", "stance", "stance TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "review_messages", "copilot", "copilot TEXT NOT NULL DEFAULT ''");
  // Coding: what the item is — feature | bugfix | hotfix | improve | investigate.
  ensureColumn(sqlite, "coding_features", "kind", "kind TEXT NOT NULL DEFAULT 'feature'");
  // A feature over several repos (iOS Lite = ios-lite + sdk, Classic…): [{repoId, baseRef}]; reference repos; Confluence pages; notes from the user.
  ensureColumn(sqlite, "coding_features", "repos", "repos TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(sqlite, "coding_features", "ref_repos", "ref_repos TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(sqlite, "coding_features", "sources", "sources TEXT NOT NULL DEFAULT '[]'");
  // The guided steps: analysis approved, steps skipped with a reason (JSON FeatureSteps).
  ensureColumn(sqlite, "coding_features", "steps", "steps TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(sqlite, "coding_tasks", "repo_id", "repo_id TEXT NOT NULL DEFAULT ''");
  // code | analyze | investigate
  ensureColumn(sqlite, "coding_tasks", "mode", "mode TEXT NOT NULL DEFAULT 'code'");
  // A document task: where it was published on Confluence, and what was reviewed / published (JSON DocPublish).
  ensureColumn(sqlite, "coding_tasks", "publish", "publish TEXT NOT NULL DEFAULT ''");
  // A QA bug fixed inside the work: the agent follows the bug-fix stage (reproducing test first).
  ensureColumn(sqlite, "coding_tasks", "bug", "bug INTEGER NOT NULL DEFAULT 0");
  // Document tasks: 'tdd' (one per repo) or 'spec' (the work's functional description, US–AC).
  ensureColumn(sqlite, "coding_tasks", "doc_kind", "doc_kind TEXT NOT NULL DEFAULT 'tdd'");
  // A task that codes UI only to screenshot it for the functional description.
  ensureColumn(sqlite, "coding_tasks", "ui_mockup", "ui_mockup INTEGER NOT NULL DEFAULT 0");
  // A task taken over from a teammate: "<member>:<their task id>".
  ensureColumn(sqlite, "coding_tasks", "from_team", "from_team TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "coding_tasks", "basis", "basis TEXT NOT NULL DEFAULT ''");
}

function open() {
  fs.mkdirSync(DB_DIR, { recursive: true });
  const sqlite = new Database(DB_PATH);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  migrate(sqlite);
  return drizzle(sqlite, { schema });
}

/**
 * Next's dev server re-evaluates modules on every hot reload, which would leak a
 * new SQLite handle each time. Stash the instance on globalThis so reloads reuse
 * one connection.
 */
const globalForDb = globalThis as unknown as {
  __jiraLogworkDb?: ReturnType<typeof open>;
};

const cached = globalForDb.__jiraLogworkDb;
// Kết nối giữ qua hot reload thì cũng giữ nguyên schema của lần mở đầu: bảng
// hay cột thêm vào code sau đó không bao giờ được tạo cho tới khi restart dev
// server ("no such table"). Chạy lại migrate trên kết nối cũ mỗi lần module
// này được nạp lại.
if (cached) migrate(cached.$client);
export const db = cached ?? open();

if (process.env.NODE_ENV !== "production") globalForDb.__jiraLogworkDb = db;

export { schema };
