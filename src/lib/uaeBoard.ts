/* ============================================================
   UAE gold pricing — live spot + the shop board as reference

   The chart follows LIVE SPOT converted to AED per gram — the same
   basis as livepriceofgold.com's Abu Dhabi page:
       24K AED/g = XAU/USD spot × 3.6725 ÷ 31.1035
   lower karats by gold content (22K = 22/24, 21K = 21/24, 18K = 18/24).

   Candles come from PAXG (a gold token that trades 24/7 and sits a
   little off spot). A scheduled GitHub job records, every ~10 min,
   true spot (Swissquote's live XAU/USD quote) next to the PAXG price,
   so the app multiplies PAXG by that measured gap ("basis").

   The same job records the Dubai Jewellery Group board — the price on
   UAE / Abu Dhabi shop boards — shown alongside as a reference only.
   ============================================================ */

export type Karat = '24K' | '22K' | '21K' | '18K'

export const USD_AED = 3.6725
export const GRAMS_PER_OZ = 31.1035
export const AED_PER_GRAM_PER_USD_OZ = USD_AED / GRAMS_PER_OZ

/** Gold content per karat (fineness). */
export const KARAT_FINENESS: Record<Karat, number> = { '24K': 1, '22K': 22 / 24, '21K': 21 / 24, '18K': 18 / 24 }

const RATES_URL = 'https://raw.githubusercontent.com/merwindc04/Trading-Scalping/rates/uae-gold.json'
const STORE_KEY = 'aurumpulse-uae-rates-v2'
const REFRESH_MS = 5 * 60 * 1000
/** The recorded PAXG→spot gap (a backup to Kitco) moves slowly — trusted for up to a week. */
const BASIS_FRESH_MS = 7 * 24 * 3600 * 1000
/** A board older than this is shown as "last known". */
const BOARD_FRESH_MS = 8 * 3600 * 1000

export interface SpotRecord {
  at: string
  xauUsd: number
  paxgUsd: number
  basis: number
  source: string
}

export interface UaeRates {
  spot: SpotRecord | null
  board: Record<string, number> | null
  boardSeenAt: string | null
  checkedAt: string
}

let current: UaeRates | null = readStored()
let fromNetwork = false
let lastFetch = 0
let inflight: Promise<UaeRates | null> | null = null
const listeners = new Set<() => void>()

function readStored(): UaeRates | null {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null')
    return v && typeof v.checkedAt === 'string' ? (v as UaeRates) : null
  } catch {
    return null
  }
}

function parse(json: unknown): UaeRates | null {
  const j = json as { spot?: SpotRecord; board?: Record<string, number>; boardSeenAt?: string; checkedAt?: string }
  if (!j?.checkedAt) return null
  const s = j.spot && j.spot.basis > 0.97 && j.spot.basis < 1.03 && j.spot.xauUsd > 100 ? j.spot : null
  const b = j.board
  const boardOk = !!b && b['24K'] > b['22K'] && b['22K'] > b['21K'] && b['21K'] > b['18K']
  return { spot: s, board: boardOk ? b! : null, boardSeenAt: boardOk ? j.boardSeenAt ?? j.checkedAt : null, checkedAt: j.checkedAt }
}

/** Load (or refresh) the rates file. Never throws. */
export function ensureUaeRates(): Promise<UaeRates | null> {
  // Refresh every 5 min after a good load; retry at most once a minute after a failure.
  if (lastFetch && Date.now() - lastFetch < (fromNetwork ? REFRESH_MS : 60_000)) return Promise.resolve(current)
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), 6000)
      const r = await fetch(`${RATES_URL}?t=${Math.floor(Date.now() / 60000)}`, { signal: ctrl.signal, cache: 'no-store' })
      clearTimeout(t)
      if (!r.ok) throw new Error(String(r.status))
      const v = parse(await r.json())
      if (v) {
        const changed = JSON.stringify(v) !== JSON.stringify(current)
        current = v
        fromNetwork = true
        try {
          localStorage.setItem(STORE_KEY, JSON.stringify(v))
        } catch {
          /* not stored */
        }
        if (changed) listeners.forEach((l) => l())
      }
    } catch {
      /* offline / blocked — keep the stored rates */
    } finally {
      lastFetch = Date.now()
      inflight = null
    }
    return current
  })()
  return inflight
}

export function getUaeRates(): UaeRates | null {
  return current
}

export function onUaeRatesChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Measured PAXG → true-spot multiplier, or null when missing / too old. */
export function spotBasis(): number | null {
  const s = current?.spot
  if (!s) return null
  return Date.now() - Date.parse(s.at) < BASIS_FRESH_MS ? s.basis : null
}

/** Karat price as a share of 24K (by gold content). */
export function karatRatio(k: Karat): number {
  return KARAT_FINENESS[k]
}

export type BoardStatus = 'live' | 'stale' | 'none'

export function boardStatus(): BoardStatus {
  if (!current?.board || !current.boardSeenAt) return 'none'
  return Date.now() - Date.parse(current.checkedAt) < BOARD_FRESH_MS ? 'live' : 'stale'
}
