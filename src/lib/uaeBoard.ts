/* ============================================================
   UAE board-rate calibration (Abu Dhabi / Dubai shop price)

   UAE gold shops — Abu Dhabi included — display the "suggested
   retail" board rate published by the Dubai Jewellery Group (DJG).
   It is set from spot but carries a small margin (~1–2 %), and its
   lower karats are NOT a plain purity fraction of 24K.

   A scheduled GitHub job records the board (with the spot seen at
   that moment) to uae-gold.json on the `rates` branch. Here we load
   it and derive:
     • premium  = board 24K ÷ (spot × 3.6725 ÷ 31.1035) at that moment
     • karat ratios straight from the board (22K/24K, 21K/24K, 18K/24K)
   so the live price equals the shop board when spot is where it was
   when the board was set, and moves with spot in between.
   ============================================================ */

export type Karat = '24K' | '22K' | '21K' | '18K'

export const USD_AED = 3.6725
export const GRAMS_PER_OZ = 31.1035

const RATES_URL = 'https://raw.githubusercontent.com/merwindc04/Trading-Scalping/rates/uae-gold.json'
const STORE_KEY = 'aurumpulse-uae-board-v1'
const REFRESH_MS = 5 * 60 * 1000
/** A board older than this is shown as "last known", not current. */
const FRESH_MS = 8 * 3600 * 1000

export interface UaeBoard {
  board: Record<string, number>
  /** Spot (USD/oz) seen when this board was recorded. */
  spotUsd: number
  premium: number
  seenAt: string
  checkedAt: string
}

/* Fallback from the DJG board of 1 Dec 2026 (24K 437.00 / 22K 404.75 / 21K 388.00 / 18K 332.75),
   used only until the live file loads (or if it cannot be reached). */
const FALLBACK: UaeBoard = {
  board: { '24K': 437, '22K': 404.75, '21K': 388, '18K': 332.75, '14K': 259.5 },
  spotUsd: 3657.22,
  premium: 1.011994,
  seenAt: '2026-12-01T04:36:07Z',
  checkedAt: '2026-12-01T04:36:07Z',
}

let current: UaeBoard | null = readStored()
let fromNetwork = false
let lastFetch = 0
let inflight: Promise<UaeBoard> | null = null
const listeners = new Set<() => void>()

function readStored(): UaeBoard | null {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null')
    return v && v.board && v.premium > 0.9 && v.premium < 1.1 ? (v as UaeBoard) : null
  } catch {
    return null
  }
}

function parse(json: unknown): UaeBoard | null {
  const j = json as { board?: Record<string, number>; checkedAt?: string; history?: { seenAt: string; spotUsd: number; premium: number; board: Record<string, number> }[] }
  const last = j?.history?.[j.history.length - 1]
  if (!j?.board || !last) return null
  const b = j.board
  if (!(b['24K'] > b['22K'] && b['22K'] > b['21K'] && b['21K'] > b['18K'])) return null
  if (!(last.premium > 0.95 && last.premium < 1.08)) return null
  return { board: b, spotUsd: last.spotUsd, premium: last.premium, seenAt: last.seenAt, checkedAt: j.checkedAt ?? last.seenAt }
}

/** Load (or refresh) the board file. Never throws; resolves to the best board available. */
export function ensureUaeBoard(): Promise<UaeBoard> {
  // Refresh every 5 min after a good load; retry at most once a minute after a failure.
  if (lastFetch && Date.now() - lastFetch < (fromNetwork ? REFRESH_MS : 60_000)) return Promise.resolve(getUaeBoard())
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), 6000)
      const r = await fetch(`${RATES_URL}?t=${Math.floor(Date.now() / 60000)}`, { signal: ctrl.signal, cache: 'no-store' })
      clearTimeout(t)
      if (!r.ok) throw new Error(String(r.status))
      const b = parse(await r.json())
      if (b) {
        const changed = !current || current.premium !== b.premium || current.board['24K'] !== b.board['24K'] || current.board['18K'] !== b.board['18K']
        current = b
        fromNetwork = true
        try {
          localStorage.setItem(STORE_KEY, JSON.stringify(b))
        } catch {
          /* not stored */
        }
        if (changed) listeners.forEach((l) => l())
      }
    } catch {
      /* offline / blocked — keep the stored or fallback board */
    } finally {
      lastFetch = Date.now()
      inflight = null
    }
    return getUaeBoard()
  })()
  return inflight
}

export function getUaeBoard(): UaeBoard {
  return current ?? FALLBACK
}

export function onUaeBoardChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Board margin over spot (multiplies the spot-converted AED/g price). */
export function boardPremium(): number {
  return getUaeBoard().premium
}

/** 24K AED/g factor applied to a USD/oz spot price. */
export function aedPerGramFactor(): number {
  return (USD_AED / GRAMS_PER_OZ) * boardPremium()
}

/** Karat price as a share of 24K, from the board itself. */
export function karatRatio(k: Karat): number {
  const b = getUaeBoard().board
  return (b[k] ?? FALLBACK.board[k]) / (b['24K'] ?? FALLBACK.board['24K'])
}

export type BoardStatus = 'live' | 'stale' | 'fallback'

export function boardStatus(): BoardStatus {
  if (!current) return 'fallback'
  return Date.now() - Date.parse(current.checkedAt) < FRESH_MS ? 'live' : 'stale'
}
