import 'server-only'
import fs from 'node:fs/promises'
import { docReviewState } from './doc-review'
import { stripFrontMatter } from './doc-storage'
import { docFingerprint } from './drive'
import { type DocStage, parsePublish } from './model'
import { docPath, patchBasis } from './runner'
import { sectionState, splitSections } from './sections'
import { getFeature, getTaskRow } from './store'
import { mateDoc, reviewsFor, sharedDocKey } from './team'

/**
 * Where a document task is between "written" and "on Confluence", kept in its basis for the status pill:
 * review (self review not clean for this text) → parts (parts not approved) → publish (ready to publish) → published.
 */
export async function refreshDocStage(taskId: number): Promise<DocStage | null> {
  const t = getTaskRow(taskId)
  const f = t ? getFeature(t.featureId) : undefined
  if (!t || !f || t.mode !== 'doc' || !f.folder) return null
  const text = stripFrontMatter(await fs.readFile(docPath(f, t), 'utf8').catch(() => '')).trim()
  let stage: DocStage | null = null
  if (text) {
    const hash = await docFingerprint(f.folder, text)
    const pub = parsePublish(t.publish)
    // Taken over and not published from here: the teammate's published version counts (same text = on Confluence).
    const mate = !pub?.pageId && t.fromTeam ? await mateDoc(f.folder, t.fromTeam) : undefined
    if (pub?.hash === hash || mate?.hash === hash) stage = 'published'
    else if (!(pub?.reviewedHash === hash || docReviewState(pub))) stage = 'review'
    else {
      const file = docPath(f, t)
      const reviews = await reviewsFor(f, `doc:${t.id}`, sharedDocKey(f, file))
      stage = splitSections(text).some((p) => sectionState(p, reviews[p.id]) !== 'ok') ? 'parts' : 'publish'
    }
  }
  patchBasis(taskId, { docStage: stage })
  return stage
}
