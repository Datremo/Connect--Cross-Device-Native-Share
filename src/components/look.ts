/*
 * Workspace look: the shared class strings for the post-session screens, matching
 * the landing page's white / pale blue / blue-violet language. Presentation only.
 */

/** Blue to violet, the brand gradient. */
export const GRADIENT = 'bg-[linear-gradient(90deg,#1E8BF7_0%,#2878F0_45%,#7A6BFF_85%,#875BFF_100%)]'

/** Primary action: gradient fill, white text, soft blue glow. */
export const gradientBtn = [
  GRADIENT,
  'text-white shadow-[0_10px_24px_-12px_rgb(40_120_240/0.7),inset_0_1px_0_rgb(255_255_255/0.25)]',
  'transition-[filter,box-shadow,transform] hover:brightness-[1.06] active:translate-y-px active:brightness-95',
].join(' ')

/** Secondary action: white pill, hairline border. */
export const softBtn = 'bg-white text-[#111A35] shadow-[0_1px_2px_rgb(17_26_53/0.05)] ring-1 ring-[#DFE6F7] hover:bg-[#F5F8FF] active:bg-[#EEF3FF]'

/** Card action (Save, Copy): pale blue pill, blue text. */
export const tonalBtn = 'bg-[#EAF1FF] font-semibold text-[#1F63D6] hover:bg-[#DDE8FF] active:bg-[#D2E0FF]'

/** Surface for the large panels (composer, cards). */
export const panel = 'bg-white/95 ring-1 ring-[#DFE6F7] shadow-[0_18px_48px_-30px_rgb(40_70_160/0.38),0_1px_2px_rgb(17_26_53/0.04)]'
