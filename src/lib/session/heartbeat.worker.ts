// Dedicated heartbeat clock. Chrome throttles main-thread timers in background tabs
// (down to one wake-up a minute after a while); a dedicated worker's timers are not,
// and its messages wake the page on time, so liveness checks keep running.

type Start = { ms: number }

const ctx = self as unknown as {
  postMessage(message: number): void
  onmessage: ((ev: MessageEvent<Start | 'stop'>) => void) | null
}

let timer: ReturnType<typeof setInterval> | null = null

ctx.onmessage = (ev) => {
  if (timer) clearInterval(timer)
  timer = null
  if (ev.data !== 'stop') timer = setInterval(() => ctx.postMessage(Date.now()), ev.data.ms)
}
