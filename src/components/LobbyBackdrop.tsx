import type { ReactNode } from 'react'
import { useReducedMotion } from 'motion/react'
import { Laptop, Lock, Smartphone } from 'lucide-react'
import { cn } from './kit'

/*
 * Landing artwork, presentation only. The supplied PNGs (public/assets) do the
 * heavy lifting; every label on top of them is live text so it stays crisp,
 * translatable and readable by screen readers. Reduced motion stops the float
 * and drift through the CSS kill switch in index.css.
 */

/** Full-bleed pale blue / lavender backdrop behind the whole landing page; its waves drift slowly. */
export function LobbyBackdrop() {
  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden bg-[#F7F9FF]" aria-hidden>
      <img
        src="/assets/hero-background.webp"
        alt=""
        decoding="async"
        className="bg-drift absolute inset-0 size-full object-cover object-[center_bottom]"
      />
      {/* keep the headline corner bright, the way the reference reads */}
      <div className="absolute inset-0 bg-[radial-gradient(70%_60%_at_18%_22%,rgb(255_255_255/0.75),transparent_70%)]" />
    </div>
  )
}

/*
 * The ribbon's centre line in hero-devices.png pixel space (1774 × 887): from the
 * laptop window, under the photo and document tiles, over the folder tile, into
 * the phone. The overlay SVG shares the image's viewBox, so it scales with it.
 */
const RIBBON = 'M 612 452 C 712 468, 800 556, 948 546 S 1150 446, 1262 456 S 1404 500, 1474 516'
const RIBBON_UPPER = 'M 612 430 C 720 440, 820 520, 960 510 S 1160 420, 1270 432 S 1410 470, 1480 488'

/** The laptop + phone illustration with its flowing ribbon, plus live security and platform labels. */
export function HeroArt({ className }: { className?: string }) {
  const reduced = useReducedMotion()
  return (
    <div className={cn('relative', className)}>
      {/* two copies of the wave artwork drifting against each other read as moving water */}
      <img
        src="/assets/hero-waves.webp"
        alt=""
        aria-hidden
        decoding="async"
        className="landing-wave pointer-events-none absolute top-[24%] left-[-22%] w-[144%] max-w-none opacity-40 [mask-image:linear-gradient(90deg,transparent,#000_20%,#000_80%,transparent)]"
      />
      <img
        src="/assets/hero-waves.webp"
        alt=""
        aria-hidden
        decoding="async"
        className="landing-wave-2 pointer-events-none absolute top-[30%] left-[-18%] w-[136%] max-w-none opacity-25 [mask-image:linear-gradient(90deg,transparent,#000_25%,#000_75%,transparent)]"
      />
      <div className="landing-float relative">
        <img
          src="/assets/hero-devices.webp"
          alt=""
          aria-hidden
          width={1774}
          height={887}
          fetchPriority="high"
          decoding="async"
          className="block h-auto w-full object-contain select-none"
          draggable={false}
        />
        {/* a soft light sweep, clipped to the artwork's own alpha */}
        <div aria-hidden className="landing-sheen pointer-events-none absolute inset-0 mix-blend-soft-light" />
        <svg
          aria-hidden
          viewBox="0 0 1774 887"
          className="pointer-events-none absolute inset-0 size-full overflow-visible mix-blend-screen"
          preserveAspectRatio="xMidYMid meet"
        >
          <defs>
            <linearGradient id="ribbon-flow" x1="612" y1="0" x2="1480" y2="0" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#7ED4FF" />
              <stop offset="0.5" stopColor="#9C8CFF" />
              <stop offset="1" stopColor="#5FB8FF" />
            </linearGradient>
            <radialGradient id="ribbon-spark">
              <stop offset="0" stopColor="#FFFFFF" />
              <stop offset="0.35" stopColor="#CFE9FF" stopOpacity="0.9" />
              <stop offset="1" stopColor="#7EA8FF" stopOpacity="0" />
            </radialGradient>
            <filter id="ribbon-glow" x="-20%" y="-50%" width="140%" height="200%">
              <feGaussianBlur stdDeviation="7" />
            </filter>
          </defs>
          {/* comets of light running laptop → phone along the ribbon */}
          <path d={RIBBON} pathLength={1000} className="ribbon-comet" stroke="url(#ribbon-flow)" strokeWidth={18} strokeLinecap="round" fill="none" filter="url(#ribbon-glow)" />
          <path d={RIBBON} pathLength={1000} className="ribbon-comet" stroke="#FFFFFF" strokeOpacity={0.85} strokeWidth={4} strokeLinecap="round" fill="none" />
          <path d={RIBBON_UPPER} pathLength={1000} className="ribbon-comet ribbon-comet-late" stroke="url(#ribbon-flow)" strokeWidth={10} strokeLinecap="round" fill="none" filter="url(#ribbon-glow)" />
          {/* data sparks riding the ribbon (SMIL ignores the CSS kill switch, so they're gated here) */}
          {!reduced &&
            [0, 1.4, 2.8].map((delay, i) => (
              <circle key={i} r={i === 1 ? 11 : 8} fill="url(#ribbon-spark)" opacity={0}>
                <animateMotion dur="4.2s" begin={`${delay}s`} repeatCount="indefinite" path={i === 1 ? RIBBON_UPPER : RIBBON} keyPoints="0;1" keyTimes="0;1" calcMode="spline" keySplines="0.45 0 0.35 1" />
                <animate attributeName="opacity" dur="4.2s" begin={`${delay}s`} repeatCount="indefinite" values="0;1;1;0" keyTimes="0;0.12;0.82;1" />
              </circle>
            ))}
        </svg>
        <Tag className="chip-bob top-[23%] left-[58%]" tone="secure">
          <Lock aria-hidden className="size-[13px] sm:size-[17px]" strokeWidth={2.2} /> 256-bit E2E
        </Tag>
      </div>
      <Tag className="chip-bob chip-bob-2 top-[89%] left-[36%] [@container(height<88px)]:hidden">
        <Laptop aria-hidden className="size-[13px] text-[#2878F0] sm:size-[18px]" strokeWidth={1.9} /> Windows PC
      </Tag>
      <Tag className="chip-bob chip-bob-3 top-[89%] left-[85%] [@container(height<88px)]:hidden">
        <Smartphone aria-hidden className="size-[13px] text-[#2878F0] sm:size-[18px]" strokeWidth={1.9} /> Android
      </Tag>
    </div>
  )
}
function Tag({ className, tone, children }: { className?: string; tone?: 'secure'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'absolute inline-flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-full px-2 text-[11px] font-semibold whitespace-nowrap sm:gap-2 sm:px-3.5 sm:text-[14.5px]',
        'h-6 sm:h-[34px]',
        tone === 'secure'
          ? 'bg-[#E9FBF3]/95 text-[#0B8A5A] shadow-[0_6px_18px_-6px_rgb(22_184_121/0.45)] ring-1 ring-[#16B879]/25'
          : 'bg-white/90 text-[#111A35] shadow-[0_6px_18px_-8px_rgb(40_80_160/0.3)] ring-1 ring-[#DFE6F7]',
        className,
      )}
    >
      {children}
    </span>
  )
}
