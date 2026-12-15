import type { SdkLocalView } from './sdk-local'

/**
 * The one rule for «the agent's failing tests are settled»: after the agent, the app ran the SDK's whole suite
 * (Test & build SDK → toàn workspace) on the current code, every test passed and none was held back by a busy
 * port. Failures the agent saw from its environment (port 3000 taken, network…) then no longer count anywhere —
 * step list, commit check, Testing cases, push gate, self-review prompt. Live: code changed after the run → not settled.
 */
export function fullSuitePassed(sdk: Pick<SdkLocalView, 'supported' | 'jobs' | 'codeChangedAt'> | null | undefined): boolean {
  const full = sdk?.supported ? sdk.jobs.testAll : undefined
  return !!full && full.state === 'ok' && !!full.tests && full.tests.failed === 0 && !full.skipped.some((x) => x.reason === 'port') && sdk!.codeChangedAt <= full.startedAt
}

/** Text for the settled case: what the agent saw and the run that settled it. */
export function rerunNote(sdk: Pick<SdkLocalView, 'jobs'> | null | undefined, failed: number): string {
  return `agent chạy ${failed} lỗi — app chạy lại full đã pass (${sdk?.jobs.testAll?.tests?.passed ?? 0} test)`
}
