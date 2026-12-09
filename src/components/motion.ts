import type { Transition } from 'motion/react'

/*
 * Liquid motion presets. Opening swells with a small elastic jiggle, closing
 * melts away quickly, and layout shifts glide like fluid. CSS overlays use the
 * matching `--ease-spring` curve in index.css (~8% overshoot).
 * <MotionConfig reducedMotion="user"> turns transforms off for reduced-motion users,
 * and components drop the blur too, leaving a plain fade.
 */

export const LIQUID_OPEN = { type: 'spring', stiffness: 420, damping: 20, mass: 0.85 } as const satisfies Transition

export const LIQUID_CLOSE = { duration: 0.2, ease: [0.32, 0.72, 0, 1] } as const satisfies Transition

export const LIQUID_LAYOUT = { type: 'spring', stiffness: 380, damping: 24, mass: 0.8 } as const satisfies Transition

/** Enter / exit for feed cards and other presence-animated surfaces. */
export function liquidPresence(reduced: boolean | null, delay = 0) {
  const blur = reduced ? {} : { filter: 'blur(4px)' }
  const sharp = reduced ? {} : { filter: 'blur(0px)' }
  return {
    initial: { opacity: 0, scale: 0.92, ...blur },
    animate: {
      opacity: 1,
      scale: 1,
      ...sharp,
      transition: { ...LIQUID_OPEN, delay, opacity: { duration: 0.18, delay }, filter: { duration: 0.22, delay } },
    },
    exit: { opacity: 0, scale: 0.92, ...blur, transition: LIQUID_CLOSE },
    transition: { layout: LIQUID_LAYOUT },
  } as const
}

/** Elastic press: dips, then springs back past rest. */
export const LIQUID_PRESS = { scale: 0.97, transition: LIQUID_OPEN } as const
