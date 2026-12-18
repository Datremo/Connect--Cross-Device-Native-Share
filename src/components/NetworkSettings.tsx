import { useState } from 'react'
import { ChevronRight, Network, ShieldCheck, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { customTurn, setCustomTurn } from '../lib/config'
import { edgeUrl } from '../lib/p2p/edge'
import { setTransportMode, transportMode, type TransportMode } from '../lib/p2p/hybridTransport'
import { useController } from '../lib/session/store'
import { Button } from './ui/button'
import { Sheet, cn } from './kit'

const MODES: { id: TransportMode; title: string; body: string; icon: typeof Zap }[] = [
  {
    id: 'smart',
    title: 'Smart zero-knowledge fallback',
    body: 'Direct P2P first (0 bytes through any server). If a network blocks it for 3.5 s, the double-encrypted Port-443 edge tunnel takes over, and Connect moves back to direct as soon as it can.',
    icon: Zap,
  },
  {
    id: 'direct',
    title: 'Strict direct P2P only',
    body: 'Content never goes through any server. On networks that block direct connections (some mobile carriers, strict Wi-Fi) devices can’t connect, and Connect says so.',
    icon: ShieldCheck,
  },
]

/** Menu row that opens the network settings (session "More" menu). */
export function NetworkSettingsButton({ large }: { large?: boolean }) {
  const [open, setOpen] = useState(false)
  const mode = transportMode()
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className={cn(
          'flex w-full items-center gap-3 rounded-[12px] px-3 text-left text-ink transition-[background-color] hover:bg-mist active:bg-mist-strong',
          large ? 'min-h-16 py-2 text-[15px] font-medium' : 'min-h-12 py-1.5 text-[14px]',
        )}
      >
        {large ? (
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-mist text-ink-2">
            <Network size={17} aria-hidden />
          </span>
        ) : (
          <Network size={16} className="shrink-0 text-ink-2" aria-hidden />
        )}
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span>Network &amp; privacy</span>
          <span className="mt-0.5 text-[12px] font-normal text-ink-2">
            {mode === 'direct' || !edgeUrl() ? 'Strict direct P2P' : 'Smart fallback (direct first)'}
          </span>
        </span>
        <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
      </button>
      {open && <NetworkSettingsSheet open={open} onOpenChange={setOpen} />}
    </>
  )
}

function NetworkSettingsSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const c = useController()
  const relay = !!edgeUrl()
  const [mode, setMode] = useState<TransportMode>(relay ? transportMode() : 'direct')
  const saved = customTurn()
  const [turnUrls, setTurnUrls] = useState(saved?.urls.join(', ') ?? '')
  const [turnUser, setTurnUser] = useState(saved?.username ?? '')
  const [turnPass, setTurnPass] = useState(saved?.credential ?? '')
  const urls = turnUrls
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const badUrl = urls.some((u) => !/^turns?:/i.test(u))

  const apply = () => {
    if (badUrl) return
    if (relay) setTransportMode(mode)
    setCustomTurn(urls.length ? { urls, username: turnUser.trim() || undefined, credential: turnPass || undefined } : null)
    onOpenChange(false)
    // the open session reconnects with the new settings (the feed stays)
    void c.reconnect(true)
    toast.success('Network settings saved', { description: 'This session reconnected with them.' })
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Network & privacy"
      description="How this browser reaches your other devices. Saved on this device only."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={apply} disabled={badUrl}>
            Save and reconnect
          </Button>
        </>
      }
    >
      <div role="radiogroup" aria-label="Connection mode" className="flex flex-col gap-2">
        {MODES.map((m) => {
          const disabled = m.id === 'smart' && !relay
          const on = mode === m.id
          return (
            <button
              key={m.id}
              role="radio"
              aria-checked={on}
              disabled={disabled}
              onClick={() => setMode(m.id)}
              className={cn(
                'flex items-start gap-3 rounded-[16px] p-3.5 text-left ring-1 transition-[background-color,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-55',
                on ? 'bg-[#EEF4FF] ring-[#2878F0]/45' : 'bg-white ring-hairline hover:bg-mist',
              )}
            >
              <span className={cn('grid size-9 shrink-0 place-items-center rounded-full', on ? 'bg-[#2878F0] text-white' : 'bg-mist text-ink-2')}>
                <m.icon size={17} aria-hidden />
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[14.5px] font-semibold text-ink">
                  {m.title}
                  {m.id === 'smart' && <span className="ml-1.5 text-[12px] font-medium text-ink-2">Recommended</span>}
                </span>
                <span className="text-[12.5px] leading-snug text-ink-2">
                  {disabled ? 'Needs an edge relay: this app was built without VITE_EDGE_RELAY_URL.' : m.body}
                </span>
              </span>
            </button>
          )
        })}
      </div>

      <details className="mt-4 rounded-[16px] bg-mist px-3.5 py-2.5 text-[13px]">
        <summary className="cursor-pointer font-semibold text-ink">Advanced: your own TURN server</summary>
        <p className="mt-1.5 text-[12.5px] leading-snug text-ink-2">
          Optional. If you have an account with a TURN provider, Connect can use it for the direct path. It only ever carries encrypted bytes. Kept in this browser only.
        </p>
        <div className="mt-2.5 flex flex-col gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[12.5px] font-medium text-ink-2">TURN URLs (comma-separated)</span>
            <input
              name="turn-urls"
              autoComplete="off"
              spellCheck={false}
              placeholder="turns:turn.example.com:443?transport=tcp"
              value={turnUrls}
              onChange={(e) => setTurnUrls(e.target.value)}
              aria-invalid={badUrl}
              className="h-10 rounded-[10px] border border-hairline bg-white px-2.5 text-[13.5px] outline-none focus:border-brand focus:ring-4 focus:ring-brand/15"
            />
            {badUrl && <span className="text-[12px] text-caution">Each URL starts with turn: or turns:</span>}
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[12.5px] font-medium text-ink-2">Username</span>
            <input
              name="turn-username"
              autoComplete="off"
              value={turnUser}
              onChange={(e) => setTurnUser(e.target.value)}
              className="h-10 rounded-[10px] border border-hairline bg-white px-2.5 text-[13.5px] outline-none focus:border-brand focus:ring-4 focus:ring-brand/15"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[12.5px] font-medium text-ink-2">Credential</span>
            <input
              name="turn-credential"
              type="password"
              autoComplete="off"
              value={turnPass}
              onChange={(e) => setTurnPass(e.target.value)}
              className="h-10 rounded-[10px] border border-hairline bg-white px-2.5 text-[13.5px] outline-none focus:border-brand focus:ring-4 focus:ring-brand/15"
            />
          </label>
        </div>
      </details>
    </Sheet>
  )
}
