const MAX_CONCURRENT_DIFFS = 3
const MAX_CONCURRENT_IMAGES = 2

/** Runs at most `limit` fetches at once; scheduling returns a function that drops the fetch if it hasn't started. */
const fetchQueue = (limit: number) => {
  type Task = { run: () => Promise<void> }
  const queue: Task[] = []
  let active = 0
  const pump = () => {
    while (active < limit) {
      // Pop LIFO so the file the user just scrolled to or clicked loads ahead of skipped files.
      const task = queue.pop()
      if (!task) break
      active++
      void task.run().finally(() => {
        active--
        pump()
      })
    }
  }
  return (run: () => Promise<void>) => {
    const task: Task = { run }
    queue.push(task)
    pump()
    return () => {
      const index = queue.indexOf(task)
      if (index !== -1) queue.splice(index, 1)
    }
  }
}
export const scheduleDiffFetch = fetchQueue(MAX_CONCURRENT_DIFFS)
// Image responses run to megabytes, so they get their own narrower queue instead of holding up text diffs.
export const scheduleImageFetch = fetchQueue(MAX_CONCURRENT_IMAGES)
