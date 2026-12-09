import { useEffect, useRef, useState } from 'react'
import { CameraOff, Loader2 } from 'lucide-react'

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>
}
type BarcodeDetectorCtor = new (opts: { formats: string[] }) => BarcodeDetectorLike

/**
 * Camera QR scanner. Uses the native BarcodeDetector (Android Chrome, Edge,
 * Samsung Internet) and falls back to jsQR (lazy-loaded) elsewhere.
 */
export default function QrScanner({ onResult }: { onResult: (text: string) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [state, setState] = useState<'starting' | 'scanning' | 'denied' | 'unsupported'>('starting')
  const cb = useRef(onResult)
  useEffect(() => {
    cb.current = onResult
  }, [onResult])

  useEffect(() => {
    let stream: MediaStream | null = null
    let raf = 0
    let stopped = false
    let lastValue = ''

    const run = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setState('unsupported')
        return
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        })
      } catch {
        setState('denied')
        return
      }
      if (stopped || !video.current) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      video.current.srcObject = stream
      await video.current.play().catch(() => undefined)
      setState('scanning')

      const Native = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector
      let native: BarcodeDetectorLike | null = null
      if (Native) {
        try {
          native = new Native({ formats: ['qr_code'] })
        } catch {
          native = null
        }
      }
      const jsqr = native ? null : (await import('jsqr')).default
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      let busy = false

      const tick = async () => {
        if (stopped) return
        const v = video.current
        if (v && v.readyState >= 2 && !busy) {
          busy = true
          try {
            let value: string | null = null
            if (native) {
              const codes = await native.detect(v)
              value = codes[0]?.rawValue ?? null
            } else if (jsqr && ctx) {
              const w = Math.min(640, v.videoWidth)
              const h = Math.round((v.videoHeight / v.videoWidth) * w)
              canvas.width = w
              canvas.height = h
              ctx.drawImage(v, 0, 0, w, h)
              const img = ctx.getImageData(0, 0, w, h)
              value = jsqr(img.data, w, h, { inversionAttempts: 'dontInvert' })?.data ?? null
            }
            if (value && value !== lastValue) {
              lastValue = value
              cb.current(value)
            }
          } catch {
            /* transient decode errors */
          } finally {
            busy = false
          }
        }
        raf = requestAnimationFrame(() => void tick())
      }
      void tick()
    }
    void run()

    return () => {
      stopped = true
      cancelAnimationFrame(raf)
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [])

  return (
    <div className="relative aspect-square w-full overflow-hidden rounded-[20px] bg-ink sm:aspect-[4/3]">
      <video ref={video} className="h-full w-full object-cover" playsInline muted aria-label="Camera preview" />
      {state === 'scanning' && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center" aria-hidden>
          <div className="relative aspect-square w-3/5 max-w-64 rounded-[28px] border-[3px] border-white/90 shadow-[0_0_0_9999px_rgb(15_23_42/0.45)]">
            <div className="absolute inset-x-5 top-1/2 h-0.5 rounded-full bg-brand/90" />
          </div>
        </div>
      )}
      {state === 'starting' && (
        <div className="absolute inset-0 grid place-items-center text-white/80">
          <Loader2 className="animate-spin" aria-label="Starting camera…" />
        </div>
      )}
      {(state === 'denied' || state === 'unsupported') && (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-mist p-6 text-center text-[14px] text-ink">
          <CameraOff className="text-ink-2" aria-hidden />
          {state === 'denied'
            ? 'Camera access is blocked. Allow it in this site’s settings, or close this and type the codes.'
            : 'This browser can’t use the camera here. Close this and type the codes instead.'}
        </div>
      )}
    </div>
  )
}
