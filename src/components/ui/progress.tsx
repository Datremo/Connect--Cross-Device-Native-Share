import * as React from 'react'
import { cn } from 'cn'
import { Progress as ProgressPrimitive } from 'radix-ui'

type Tone = 'brand' | 'live' | 'caution'
const TONE: Record<Tone, string> = { brand: 'bg-brand', live: 'bg-live', caution: 'bg-caution-dot' }

/** value: 0–100. Indicator moves with a compositor-only transform tween. */
function Progress({
  className,
  value,
  tone = 'brand',
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root> & { tone?: Tone }) {
  const v = Math.max(0, Math.min(100, value ?? 0))
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={v}
      className={cn('relative h-1.5 w-full overflow-hidden rounded-full bg-mist', className)}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className={cn('h-full w-full origin-left rounded-full transition-transform duration-300 ease-linear', TONE[tone])}
        style={{ transform: `translateX(-${100 - v}%)` }}
      />
    </ProgressPrimitive.Root>
  )
}

export { Progress }
