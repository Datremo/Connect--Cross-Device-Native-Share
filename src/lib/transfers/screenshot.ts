/**
 * One screenshot through the browser's screen-share picker (the browser asks every time;
 * no web page can capture the screen silently). Grabs a single frame, stops the capture at
 * once, and returns it as a PNG file. Nothing is recorded or kept.
 */
export const canScreenshot = (): boolean =>
  typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia && !/Android|iPhone|iPad/i.test(navigator.userAgent)

export async function captureScreenshot(): Promise<File> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false })
  try {
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    await video.play()
    // let the first real frame arrive
    await new Promise((r) => setTimeout(r, 180))
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    canvas.getContext('2d')!.drawImage(video, 0, 0)
    video.srcObject = null
    const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Couldn’t capture the screen'))), 'image/png'))
    const ts = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
    return new File([blob], `screenshot-${ts}.png`, { type: 'image/png' })
  } finally {
    for (const t of stream.getTracks()) t.stop()
  }
}
