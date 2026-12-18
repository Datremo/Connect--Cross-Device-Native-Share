import type { JsonValue } from 'trystero'
import type { BulkHub } from './bulk'
import { HybridRoom, edgeEnabled } from './hybridTransport'
import type { ChunkRequest, CtlMessage, DeviceProfile, DigestRequest } from './protocol'

/** `edge`: reachable only through the encrypted edge tunnel right now. */
export type PathKind = 'lan' | 'p2p' | 'relayed' | 'edge' | 'unknown'

export interface RoomHandles {
  room: HybridRoom
  ctl: HybridRoom['ctl']
  chunk: HybridRoom['chunk']
  digest: HybridRoom['digest']
  profile: HybridRoom['profile']
}

/**
 * Opens the session's room: direct WebRTC through Trystero plus, in Smart mode with a
 * relay configured, the encrypted edge tunnel (hybridTransport.ts). `rtc` is the
 * session's tracked RTCPeerConnection class (IceWatch), so the session sees every
 * handshake; `bulk` receives each device's file lane on whichever path carries it.
 */
export function openRoom(room: string, passcode: string, rtc?: typeof RTCPeerConnection, bulk?: BulkHub | null): RoomHandles {
  const r = new HybridRoom({ room, passcode, rtc, bulk, identity: 'local', edge: edgeEnabled() })
  return { room: r, ctl: r.ctl, chunk: r.chunk, digest: r.digest, profile: r.profile }
}

/** Closes a device's connections so it can come back with a fresh handshake at once. */
export function closePeer(room: HybridRoom, peerId: string): void {
  room.dropPeer(peerId)
}

export const asCtl = (m: CtlMessage): JsonValue => m as unknown as JsonValue
export const asChunkReq = (r: ChunkRequest): JsonValue => r as unknown as JsonValue
export const asDigestReq = (r: DigestRequest): JsonValue => r as unknown as JsonValue
export const asProfile = (p: DeviceProfile): JsonValue => p as unknown as JsonValue

/** Classifies the selected ICE candidate pair: same-LAN, internet P2P, or TURN-relayed. */
export async function detectPath(pc: RTCPeerConnection | null): Promise<PathKind> {
  if (!pc) return 'unknown'
  try {
    const stats = await pc.getStats()
    let pairId: string | undefined
    stats.forEach((s: { type: string; selectedCandidatePairId?: string }) => {
      if (s.type === 'transport' && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId
    })
    type PairStat = {
      type: string
      id: string
      nominated?: boolean
      state?: string
      selected?: boolean
      localCandidateId?: string
      remoteCandidateId?: string
    }
    let pair: PairStat | undefined
    stats.forEach((s: PairStat) => {
      if (s.type !== 'candidate-pair') return
      if (pairId ? s.id === pairId : s.selected || (s.nominated && s.state === 'succeeded')) pair = s
    })
    if (!pair) return 'unknown'
    const local = pair.localCandidateId ? (stats.get(pair.localCandidateId) as { candidateType?: string } | undefined) : undefined
    const remote = pair.remoteCandidateId ? (stats.get(pair.remoteCandidateId) as { candidateType?: string } | undefined) : undefined
    if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') return 'relayed'
    if (local?.candidateType === 'host' && remote?.candidateType === 'host') return 'lan'
    return 'p2p'
  } catch {
    return 'unknown'
  }
}
