import { CardSkeleton, LoadingNote, Shimmer } from '../../../../skeleton'

/** Shown at once when a task opens (the page reads git, tests and the agent's log — a few seconds). */
export default function TaskLoading() {
  return (
    <>
      <header className="mb-4 flex flex-col gap-2">
        <Shimmer className="h-3 w-64" />
        <Shimmer className="h-6 w-80" />
      </header>
      <div className="flex flex-col gap-3">
        <CardSkeleton lines={3} />
        <CardSkeleton lines={6} />
      </div>
      <LoadingNote>Đang mở task…</LoadingNote>
    </>
  )
}
