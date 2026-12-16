import { CardSkeleton, LoadingNote, Shimmer } from '../../skeleton'

/** Coding pages: their own wait screen instead of the task board's «tải từ Jira». */
export default function CodingLoading() {
  return (
    <>
      <header className="mb-4 flex flex-col gap-2">
        <Shimmer className="h-3 w-64" />
        <Shimmer className="h-6 w-80" />
      </header>
      <div className="flex flex-col gap-3">
        <CardSkeleton lines={4} />
        <CardSkeleton lines={4} />
      </div>
      <LoadingNote>Đang tải…</LoadingNote>
    </>
  )
}
