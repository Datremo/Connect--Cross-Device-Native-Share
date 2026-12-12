import { joinRoom, type Room, type JsonValue } from 'trystero'
import { APP_ID, RELAY_REDUNDANCY, iceConfig } from '../config'
import type { ChunkRequest, CtlMessage, DeviceProfile, DigestRequest } from './protocol'

export type PathKind = 'lan' | 'p2p' | 'relayed' | 'unknown'

export interface RoomHandles {
  room: Room
  ctl: ReturnType<typeof makeCtl>
  chunk: ReturnType<typeof makeChunk>
  digest: ReturnType<typeof makeDigest>
  profile: ReturnType<typeof makeProfile>
}

const makeCtl = (room: Room) => room.makeAction<JsonValue>('ctl')
const makeChunk = (room: Room) => room.makeAction<JsonValue, ArrayBuffer>('chunk', { kind: 'request' })
/** Integrity check for streamed files: a holder answers with the file's SHA-256 chunk-digest root. */
const makeDigest = (room: Room) => room.makeAction<JsonValue, ArrayBuffer>('digest', { kind: 'request' })

const makeProfile = (room: Room) => room.makeUserState<JsonValue>('profile', null, { maxBytes: 1024 })

/**
 * Joins the Trystero room. `rtc` is the session's tracked RTCPeerConnection class
 * (IceWatch.Rtc), so the session sees every handshake Trystero starts.
 */
export function openRoom(room: string, passcode: string, rtc?: typeof RTCPeerConnection): RoomHandles {
  const r = joinRoom(
    {
      appId: APP_ID,
      password: passcode,
      ...iceConfig(),
      // candidates go out as they are found, never after waiting for gathering to finish
      // (Trystero's default; stated so a future default change can't add a 15 s gather wait)
      trickleIce: true,
      rtcPolyfill: rtc,
      relayConfig: { redundancy: RELAY_REDUNDANCY },
      // Per-profile persistent identity: survives refresh, so a device keeps its userId.
      identity: 'local',
    },
    room,
  )
  return { room: r, ctl: makeCtl(r), chunk: makeChunk(r), digest: makeDigest(r), profile: makeProfile(r) }
}

/** Closes a peer's connection so Trystero treats it as stale and accepts a fresh handshake at once. */
export function closePeer(room: Room, peerId: string): void {
  try {
    room.getPeers()[peerId]?.connection?.close()
  } catch {
    /* already closed */
  }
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
