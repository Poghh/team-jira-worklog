import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

/** Each file's last change (ms), for `&v=` in its URL: a file rewritten under the same name then shows anew. */
export async function fileVersions(dir: string, names: string[]): Promise<Record<string, number>> {
  const at = await Promise.all(names.map((n) => fs.stat(path.join(dir, n)).then((st) => Math.round(st.mtimeMs), () => 0)))
  return Object.fromEntries(names.map((n, i) => [n, at[i]]))
}
