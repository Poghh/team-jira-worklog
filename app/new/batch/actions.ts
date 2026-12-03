'use server'

import { revalidatePath } from 'next/cache'

import { reviewBatch, structureBatch } from '@/lib/ai/batch'
import { generateTask, pointRulesText } from '@/lib/ai/gemini'
import { checkBatch } from '@/lib/batch/jira'
import { type BatchItem, type BatchSettings, type JiraCheck, composeSummary } from '@/lib/batch/model'
import { deleteBatch, getBatch, recordItem, saveBatch } from '@/lib/batch/store'
import { createIssue } from '@/lib/jira/create'
import { getProjectMeta } from '@/lib/jira/meta'
import { getTeamScope } from '@/lib/settings'

type Result<T = object> = ({ ok: true } & T) | { ok: false; message: string }

const fail = (error: unknown, fallback: string) => ({
  ok: false as const,
  message: error instanceof Error ? error.message : fallback,
})

export async function saveBatchAction(input: {
  id?: number
  name: string
  source: string
  items: BatchItem[]
  settings: BatchSettings
}): Promise<Result<{ id: number }>> {
  try {
    return { ok: true, id: saveBatch(input) }
  } catch (error) {
    return fail(error, 'Không lưu được')
  }
}

export async function deleteBatchAction(id: number): Promise<Result> {
  try {
    deleteBatch(id)
    revalidatePath('/new/batch')
    return { ok: true }
  } catch (error) {
    return fail(error, 'Không xoá được')
  }
}

/** Gemini reads the whole file. Nothing is saved or created here. */
export async function geminiStructureAction(source: string): Promise<Result<{ items: BatchItem[]; notes: string[]; model: string; calls: number }>> {
  if (!source.trim()) return { ok: false, message: 'Chưa có nội dung file' }
  try {
    return { ok: true, ...(await structureBatch(source)) }
  } catch (error) {
    return fail(error, 'Gemini lỗi')
  }
}

export async function geminiReviewAction(items: BatchItem[]): Promise<Result<{ notes: Record<string, string>; general: string[]; model: string }>> {
  try {
    return { ok: true, ...(await reviewBatch(items)) }
  } catch (error) {
    return fail(error, 'Gemini lỗi')
  }
}

/** One row rewritten, the same way the single-task composer does it. */
export async function geminiRewriteAction(
  item: BatchItem,
  parentTitle: string | null,
): Promise<Result<{ title: string; description: string; dod: string; points: number | null }>> {
  const idea = [item.title, item.description, item.dod && `DoD:\n${item.dod}`, item.source && item.source !== item.title && `Dòng gốc: ${item.source}`]
    .filter(Boolean)
    .join('\n\n')
  try {
    const r = await generateTask(idea, { pointRules: pointRulesText(), parentSummary: parentTitle ?? undefined })
    return { ok: true, title: r.title, description: r.description, dod: r.dod, points: r.storyPoints ?? null }
  } catch (error) {
    return fail(error, 'Gemini lỗi')
  }
}

/** Read-only: duplicates on Jira and the existing keys the file names. */
export async function checkJiraAction(items: BatchItem[]): Promise<Result<{ check: JiraCheck }>> {
  try {
    return { ok: true, check: await checkBatch(items) }
  } catch (error) {
    return fail(error, 'Không đọc được Jira')
  }
}

/**
 * Creates ONE row of a saved batch on Jira and records its key on the batch.
 *
 * Reads the row from the database, not from the browser, so what is created is
 * what was saved and reviewed — and a row that already has a key is never sent
 * again, whatever the page thinks.
 */
export async function createBatchItemAction(
  batchId: number,
  itemId: string,
): Promise<Result<{ key: string; url: string; warning?: string }>> {
  const batch = getBatch(batchId)
  const item = batch?.items.find((i) => i.id === itemId)
  if (!batch || !item) return { ok: false, message: 'Không thấy dòng này trong lô đã lưu' }
  if (item.key) return { ok: true, key: item.key, url: item.url ?? '' }
  if (!item.include) return { ok: false, message: 'Dòng này đang bị bỏ chọn' }

  const parent = item.parentId ? batch.items.find((i) => i.id === item.parentId) : null
  const parentKey = item.parentId ? (parent?.key ?? parent?.existingKey ?? null) : batch.settings.epicKey
  if (!parentKey) {
    const message = item.parentId ? 'Task cha chưa được tạo' : 'Chưa chọn epic'
    recordItem(batchId, itemId, { key: null, url: null, error: message })
    return { ok: false, message }
  }

  try {
    const meta = await getProjectMeta()
    const type = item.parentId
      ? meta.issueTypes.find((t) => t.subtask)
      : (meta.issueTypes.find((t) => !t.subtask && t.hierarchyLevel === 0 && t.name === 'Task') ??
        meta.issueTypes.find((t) => !t.subtask && t.hierarchyLevel === 0))
    if (!type) throw new Error(item.parentId ? 'Project không có loại Subtask' : 'Project không có loại Task')

    const created = await createIssue({
      issueTypeId: type.id,
      summary: composeSummary(item.title, batch.settings.prefixes, getTeamScope().prefix),
      description: item.description,
      dod: item.dod,
      parentKey,
      sprintId: item.parentId ? null : batch.settings.sprintId,
      // A Task's estimate is the sum of its subtasks — same rule as the composer.
      storyPoints: item.parentId ? item.points : null,
      assignToMe: batch.settings.assignToMe,
    })
    recordItem(batchId, itemId, { key: created.key, url: created.url, error: null })
    return {
      ok: true,
      key: created.key,
      url: created.url,
      warning: created.storyPointsPending ? `${created.key} chưa ghi được story point` : undefined,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Không tạo được issue'
    recordItem(batchId, itemId, { key: null, url: null, error: message })
    return { ok: false, message }
  }
}

/** After a run: the board and the list of saved batches show the new issues. */
export async function batchDoneAction(): Promise<void> {
  revalidatePath('/')
  revalidatePath('/new/batch')
}
