/** "45 s left", "3 min left", "1 h 20 min left" */
export function formatEta(sec: number): string {
  if (sec < 60) return `${Math.max(1, Math.round(sec))} s left`
  const min = Math.round(sec / 60)
  if (min < 60) return `${min} min left`
  const h = Math.floor(min / 60)
  return `${h} h ${min % 60} min left`
}
