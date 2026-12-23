import 'server-only'

import os from 'node:os'
import path from 'node:path'

import { taskPrefixes } from './guard'

import { eq } from 'drizzle-orm'

import { db } from '@/lib/db'
import { settings } from '@/lib/db/schema'

/**
 * Settings of the Coding module, under `mod:coding:`. Repos are not here: a
 * feature picks one of the clones configured in Code review.
 */
const KEY = 'mod:coding:config'

export interface CodingConfig {
  /** Shared folder (Google Drive for desktop, the team's Shared drive) holding one sub-folder per work the team shares. */
  driveRoot: string
  /** Folder on this machine only, for work kept private ('' = none: every work goes to the shared folder). */
  localRoot: string
  /** Where task worktrees go — outside this app's tree, and not in a temp dir that a reboot clears. */
  worktreeRoot: string
  /** The code editor app worktrees open in (VS Code, Cursor…); '' = VS Code found on this Mac. */
  editorApp?: string
  /** Name this machine's member writes under: status/<member>.md, journal/…-<member>.md. */
  member: string
  /** xcodebuild scheme and destination the agent tests with. */
  scheme: string
  destination: string
  /** Extra xcodebuild arguments, e.g. -workspace X.xcworkspace or -testPlan Unit. */
  testArgs: string
  /** USD a feature may spend before agents stop and ask. */
  /** Per work item, USD; 0 = no limit. */
  maxCostUsd: number
  /** Agents running at once. */
  concurrency: number
  /** Old single model / effort for every agent — replaced by stageModels; kept so saved configs still read. */
  model: string
  effort: string
  /** Per kind of agent turn (stages.ts): model / effort chosen here; empty = the stage's default. */
  stageModels: Record<string, { model: string; effort: string }>
  /** Clones of other platforms' code (web, desktop…) the analysis may read — never written to. */
  refRepos: RefRepo[]
  /**
   * Per repo (Code review preset id): its own xcodebuild scheme / arguments, or a whole command (cargo test… for the Rust SDK); empty = the defaults above.
   * `setup`: what the app runs once in a new task worktree before the agent builds (iOS Classic: xcodegen && pod install) — the user's own command.
   * `xcode`: the Xcode app this repo builds with (iOS Classic 26.1, iOS Lite 27.2), given as DEVELOPER_DIR — the Mac's xcode-select stays as it is.
   * `destination`: its own simulator (an older Xcode has no newer iOS runtime); empty = the one above.
   */
  repoTests: Record<string, { scheme: string; testArgs: string; command?: string; setup?: string; xcode?: string; destination?: string; /** Format / lint checks the repo's CI runs, one command per line (e.g. swiftformat --lint .). */ lint?: string }>
  /**
   * Per repo: which branch brings new code into the work's branches, and how.
   * Default master by the team's rule (rebase if never merged into ctalk/develop, else merge);
   * iOS Classic rebases develop.
   */
  repoSync: Record<string, RepoSync>
  /** Per repo: the prefix of its branches ('ctalk/' by default; iOS Classic uses none: feature/…, task/…). */
  repoBranchPrefix: Record<string, string>
  /** After the agent finishes a task, a read-only reviewer checks the change and the agent fixes it — up to this many rounds (0 = off). */
  reviewRounds: number
  /** Code review template (Cấu hình → Mẫu tài liệu) the functional description (US–AC) follows; '' = none. */
  specTemplateId: string
  /** Language of the functional description (customers and QC read it). */
  specLang: 'vi' | 'en'
  /** Confluence pages used as templates, saved as markdown under data/coding/templates/. */
  templatePages: TemplatePage[]
}

export interface RepoSync {
  from: string
  /** rule = the team's §2 rule (rebase / merge by whether the branch reached ctalk/develop); rebase / merge = always. */
  how: 'rule' | 'rebase' | 'merge'
}

export const syncOf = (cfg: Pick<CodingConfig, 'repoSync'>, repoId: string): RepoSync => {
  const v = cfg.repoSync?.[repoId]
  return { from: v?.from?.trim() || 'master', how: v?.how === 'rebase' || v?.how === 'merge' ? v.how : 'rule' }
}

export interface TemplatePage {
  /** spec = functional description (US–AC); tdd = TDD of `repoId`. */
  kind: 'spec' | 'tdd'
  repoId: string
  url: string
  pageId: string
  title: string
  /** Absolute path of the saved markdown. */
  file: string
  savedAt: string
}

export interface RefRepo {
  id: string
  name: string
  path: string
  note: string
}

export const DEFAULTS: CodingConfig = {
  driveRoot: '',
  localRoot: '',
  worktreeRoot: path.join(os.homedir(), 'jira-logwork-coding'),
  member: '',
  scheme: '',
  destination: 'platform=iOS Simulator,name=iPhone 17,OS=27.2',
  testArgs: '',
  maxCostUsd: 0,
  concurrency: 2,
  model: '',
  effort: '',
  stageModels: {},
  refRepos: [],
  repoTests: {},
  repoSync: {},
  repoBranchPrefix: {},
  reviewRounds: 2,
  specTemplateId: '',
  specLang: 'vi',
  templatePages: [],
}

export function getCodingConfig(): CodingConfig {
  const raw = db.select().from(settings).where(eq(settings.key, KEY)).get()?.value
  if (!raw) return { ...DEFAULTS }
  try {
    return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<CodingConfig>) }
  } catch {
    return { ...DEFAULTS }
  }
}

export function setCodingConfig(next: CodingConfig) {
  const value = JSON.stringify(next)
  const stamp = Math.floor(Date.now() / 1000)
  db.insert(settings).values({ key: KEY, value, updatedAt: stamp }).onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: stamp } }).run()
}

/** A member name as file names use it: lower case, a-z 0-9 and "-". */
export function memberSlug(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

/** A work's folder is in the shared folder (the team sees it), not this machine's own. */
export function isShared(cfg: Pick<CodingConfig, 'driveRoot'>, folder: string): boolean {
  if (!cfg.driveRoot || !folder) return false
  const root = path.resolve(cfg.driveRoot)
  return path.resolve(folder).startsWith(root + path.sep)
}

/** A repo's branch prefix: 'ctalk/' unless set ('' = none). */
export const branchPrefixOf = (cfg: Pick<CodingConfig, 'repoBranchPrefix'>, repoId: string): string => {
  const v = cfg.repoBranchPrefix?.[repoId]
  return typeof v === 'string' ? v.trim().replace(/^\/+/, '').replace(/([^/])$/, '$1/') : 'ctalk/'
}

/** The task branch prefixes the guard allows for this repo (ctalk/, plus its own: none for iOS Classic → task/…). */
export const taskPrefixesOf = (cfg: Pick<CodingConfig, 'repoBranchPrefix'>, repoId: string): string[] => taskPrefixes(branchPrefixOf(cfg, repoId))

/** The Xcode a repo builds with, for every process run for it (the agent, worktree setup): DEVELOPER_DIR. */
export function xcodeEnv(cfg: CodingConfig, repoId: string): Record<string, string> {
  const app = cfg.repoTests[repoId]?.xcode?.trim()
  return app ? { DEVELOPER_DIR: path.join(app, 'Contents', 'Developer') } : {}
}
