import 'server-only'

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** One iPhone screen, in points: every mockup image is this frame, at @3x. */
export const IPHONE = { w: 390, h: 844, scale: 3 } as const

const BROWSERS = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser']

async function browser(): Promise<string | null> {
  for (const b of BROWSERS)
    if (
      await fs
        .access(b)
        .then(() => true)
        .catch(() => false)
    )
      return b
  return null
}

/** Width and height of a PNG (its IHDR), or null for anything else. */
export async function pngSize(file: string): Promise<{ w: number; h: number } | null> {
  const fh = await fs.open(file, 'r').catch(() => null)
  if (!fh) return null
  try {
    const buf = Buffer.alloc(24)
    await fh.read(buf, 0, 24, 0)
    if (buf.readUInt32BE(0) !== 0x89504e47 || buf.toString('ascii', 12, 16) !== 'IHDR') return null
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  } finally {
    await fh.close()
  }
}

/** The shape of one iPhone screen (390×844 at any scale, 2% leeway). */
export const isIphoneFrame = (s: { w: number; h: number }) => Math.abs(s.w / s.h - IPHONE.w / IPHONE.h) <= (IPHONE.w / IPHONE.h) * 0.02

/**
 * Each `<name>.html` the agent wrote in `dir` rendered to `<name>.png`: one
 * iPhone screen (390×844 pt at @3x), in a headless browser with a throwaway
 * profile — the user's own browser and its data are never touched.
 */
export async function renderHtmlMockups(dir: string): Promise<{ rendered: string[]; failed: Array<{ name: string; why: string }> }> {
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => /\.html?$/i.test(n)).sort()
  const rendered: string[] = []
  const failed: Array<{ name: string; why: string }> = []
  if (!names.length) return { rendered, failed }
  const bin = await browser()
  if (!bin) return { rendered, failed: names.map((name) => ({ name, why: 'không tìm thấy Chrome / Chromium / Edge / Brave trên máy' })) }
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'coding-mockup-'))
  try {
    for (const name of names) {
      const out = path.join(dir, name.replace(/\.html?$/i, '.png'))
      try {
        await fs.rm(out, { force: true })
        await run(
          bin,
          [
            '--headless=new',
            '--disable-gpu',
            '--hide-scrollbars',
            '--no-first-run',
            '--no-default-browser-check',
            '--allow-file-access-from-files',
            `--user-data-dir=${profile}`,
            `--force-device-scale-factor=${IPHONE.scale}`,
            `--window-size=${IPHONE.w},${IPHONE.h}`,
            '--default-background-color=ffffffff',
            '--virtual-time-budget=3000',
            `--screenshot=${out}`,
            `file://${path.join(dir, name)}`,
          ],
          { timeout: 60_000 },
        )
        const size = await pngSize(out)
        if (!size) throw new Error('trình duyệt không ra ảnh')
        rendered.push(path.basename(out))
      } catch (err) {
        failed.push({ name, why: (err as Error).message.split('\n')[0].slice(0, 200) })
      }
    }
  } finally {
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {})
  }
  return { rendered, failed }
}
