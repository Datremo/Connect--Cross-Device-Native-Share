/** Two devices joined by a link: filled dot (this device) → ring (the other). */
export function BrandMark({ className, live }: { className?: string; live?: boolean }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden>
      <rect x="0" y="0" width="64" height="64" rx="18" fill="#1a73e8" />
      <circle cx="21.1" cy="32" r="6.1" fill="#fff" />
      <circle cx="42.9" cy="32" r="5.25" fill="none" stroke="#fff" strokeWidth="3.3" opacity={live === false ? 0.6 : 1} />
      <line x1="25.6" y1="32" x2="35.8" y2="32" stroke="#fff" strokeWidth="3.1" strokeLinecap="round" strokeDasharray={live === false ? '2 3' : undefined} />
    </svg>
  )
}
