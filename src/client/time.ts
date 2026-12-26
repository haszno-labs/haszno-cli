/** Local date and time, e.g. 2026-12-23 16:18. */
export function localDateTime(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
}

/** The same for a time of the server; what is no time is shown as nothing. */
export function localTimeOf(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '–' : localDateTime(date)
}
