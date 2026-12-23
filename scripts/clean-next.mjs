// `npm run dev` runs this first: when the Storage page (Settings → Dung lượng) asked for it, Next's dev cache
// (.next) is removed before the server starts — it cannot be removed while the server uses it.
import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'

const mark = path.join(process.cwd(), 'data', '.clean-next-on-start')
if (existsSync(mark)) {
  rmSync(path.join(process.cwd(), '.next'), { recursive: true, force: true })
  rmSync(mark, { force: true })
  console.log('[clean-next] Đã xoá .next theo hẹn ở trang Dung lượng.')
}
