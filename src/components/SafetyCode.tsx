import { Loader2, ShieldCheck } from 'lucide-react'
import { useSession } from '../lib/session/store'
import { cn } from './kit'

/**
 * Safety fingerprint of this session's credentials. Two devices showing the same
 * symbols and code joined with the same Session ID and passcode.
 */
export function SafetyCode({ className, compact = false }: { className?: string; compact?: boolean }) {
  const { fingerprint: fp } = useSession()
  return (
    <section
      aria-label="Safety code"
      className={cn('rounded-[18px] bg-[linear-gradient(180deg,#F7FAFF,#EEF3FF)] p-3.5 ring-1 ring-[#DFE6F7]', className)}
    >
      <div className="flex items-center gap-2 text-[12px] font-semibold tracking-[0.06em] text-[#56627E] uppercase">
        <ShieldCheck size={14} className="text-[#16B879]" aria-hidden /> Safety code
      </div>
      {fp ? (
        <div className="mt-2.5 flex items-center gap-2" aria-label={`${fp.names.join(', ')}, ${fp.code.split('').join(' ')}`} role="img">
          {fp.symbols.map((sym, i) => (
            <span
              key={i}
              title={fp.names[i]}
              className={cn(
                'grid place-items-center rounded-[12px] bg-white shadow-[0_1px_2px_rgb(17_26_53/0.06)] ring-1 ring-[#DFE6F7]',
                compact ? 'size-9 text-[19px]' : 'size-11 text-[22px]',
              )}
              aria-hidden
            >
              {sym}
            </span>
          ))}
          <span
            className={cn('ml-auto font-mono font-semibold tracking-[0.14em] text-[#111A35]', compact ? 'text-[16px]' : 'text-[18px]')}
            translate="no"
            aria-hidden
          >
            {fp.code}
          </span>
        </div>
      ) : (
        <div className="mt-2.5 flex h-11 items-center gap-2 text-[13px] text-[#56627E]">
          <Loader2 size={15} className="animate-spin" aria-hidden /> Deriving…
        </div>
      )}
      <p className="mt-2.5 text-[12.5px] leading-snug text-[#56627E]">Match this code on both devices to verify your encrypted tunnel.</p>
    </section>
  )
}
