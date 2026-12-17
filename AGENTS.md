<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# External APIs (GitHub, Confluence, Jira) — never spam them

They run on the user's own tokens with an hourly quota (GitHub: 5000 calls / hour per token). One page that loops over
tasks on each refresh can spend it all and break every module for that user.

- Never call them from a page render, a `router.refresh()` / `setInterval` poll, or a background tick without a cache
  or throttle. Read from the local DB first; go to the API only when the data must be fresh.
- No per-task / per-item loops of API calls on a render or a poll. Batch (one list call), or throttle per item
  (e.g. at most once a minute — see `syncMockupPrs` in `lib/modules/coding/pr.ts`).
- GitHub reads go through `gh()` / `graphql()` in `lib/modules/code-review/github.ts`: cached 45 s and shared while in
  flight; writes drop the cache. Do not `fetch` api.github.com directly elsewhere.
- Polls: the slowest period that still works (15 s or more), and only while something is running.
- Check the count after a change: `GET /api/debug/github` lists the GitHub calls of the last hour by kind and caller.
