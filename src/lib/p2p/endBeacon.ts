import { HybridRoom, edgeEnabled } from './hybridTransport'
import { parseCtl, type CtlMessage } from './protocol'
import { asCtl } from './room'

/**
 * A room this tab no longer uses, watched for a while so devices that were away when it
 * changed are told what happened the moment they come back:
 *
 * - **End listener** (after End & wipe all, sent or received; 10 min): a device saying
 *   `hello` with the ended epoch gets `end` with the host's end proof, and wipes.
 * - **Old-room guard** (host only, after removing a device; 15 min): a device that was in
 *   the session gets `rekey` with the new codes; anyone else holding the old codes (the
 *   removed device, also after its wipe gave it a new identity) gets `kick`.
 *
 * It holds no content and stores nothing: the room code, passcode and the answers are in
 * memory only. It speaks through the same secured hybrid room as a session (direct and,
 * in Smart mode, the edge tunnel), so a device reachable only through the relay hears it too. Everything it receives except `hello` is ignored. It stops after its time,
 * when the tab closes, or when this tab opens the same room again.
 */
export const BEACON_MS = 10 * 60_000
export const GUARD_MS = 15 * 60_000

const watches = new Map<string, () => void>()

interface WatchOptions {
  /**
   * `none`: a throwaway identity never written to IndexedDB (the session is wiped).
   * `local`: this browser's own identity, so receivers see the host itself.
   */
  identity: 'none' | 'local'
  ms: number
  /** the replies to a `hello` from this authenticated device (in order), or [] to stay silent */
  answer: (hello: Extract<CtlMessage, { t: 'hello' }>, userId: string) => CtlMessage[]
}

function watchRoom(room: string, passcode: string, opts: WatchOptions): void {
  stopEndBeacon(room)
  let r: HybridRoom
  try {
    r = new HybridRoom({ room, passcode, identity: opts.identity, edge: edgeEnabled() })
  } catch {
    return
  }
  const ctl = r.ctl
  const told = new Set<string>()
  ctl.onMessage((data, ctx) => {
    const msg = parseCtl(data)
    if (msg?.t !== 'hello' || told.has(ctx.peerId)) return
    const replies = opts.answer(msg, ctx.userId)
    if (!replies.length) return
    told.add(ctx.peerId)
    void (async () => {
      for (const m of replies) await ctl.send(asCtl(m), { target: ctx.peerId }).catch(() => undefined)
    })()
  })
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    if (watches.get(room) === stop) watches.delete(room)
    void r.leave().catch(() => undefined)
  }
  const timer = setTimeout(stop, opts.ms)
  watches.set(room, stop)
}

/** After an end: tell a returning device on one of `epochs` to wipe (with the host's proof, when known). */
export function startEndBeacon(room: string, passcode: string, epochs: string[], proof: string | null): void {
  const ended = new Set(epochs.filter(Boolean))
  if (!ended.size || !passcode) return
  watchRoom(room, passcode, {
    identity: 'none',
    ms: BEACON_MS,
    // anyone else (joining with old codes, or reusing them) learns that this is no device of a live session
    answer: (hello) => [hello.epoch && ended.has(hello.epoch) ? { t: 'end', epoch: hello.epoch, ...(proof ? { proof } : {}) } : { t: 'gone' }],
  })
}

/**
 * Host only, after removing a device: the old room answers a returning member with the
 * new codes and anyone else with `kick`. Runs under the host's own identity, the only one
 * those devices obey. A device that comes back wiped (fresh identity, its own new epoch,
 * itself as host) first gets a bare `hello` for the session (no items) naming this host,
 * so it converges and then accepts the `kick`.
 */
export function startOldRoomGuard(
  room: string,
  passcode: string,
  removed: string,
  members: Set<string>,
  next: { room: string; key: string },
  session: { host: string; epoch: string; since: number; hostAt: number; endHash: string | null },
): void {
  const intro: CtlMessage = {
    t: 'hello',
    epoch: session.epoch,
    since: session.since,
    items: [],
    deleted: [],
    have: [],
    ended: [],
    receipts: [],
    host: session.host,
    hostAt: session.hostAt,
    endHash: session.endHash,
    build: 0,
  }
  watchRoom(room, passcode, {
    identity: 'local',
    ms: GUARD_MS,
    answer: (_hello, userId) => (userId !== removed && members.has(userId) ? [{ t: 'rekey', room: next.room, key: next.key }] : [intro, { t: 'kick' }]),
  })
}

/** Stops the watch on this room (the tab is joining it again, or erasing everything). */
export function stopEndBeacon(room: string): void {
  watches.get(room)?.()
}

export function stopAllEndBeacons(): void {
  for (const stop of [...watches.values()]) stop()
}
