import type { Candle, Direction, Timeframe } from '@/types/market'
import { ema, rsi, clamp } from './indicators'

/* ============================================================
   Short-term & long-term trade calls

   The main Signal stays on WAIT until an edge is proven on the
   chart timeframe — correct, but it hides which way the market
   leans. These two calls answer the plain question per horizon:

     Short-term (minutes → hours):  5m · 15m · 1H
     Long-term  (days → weeks):     4H · 1D · 1W

   Each frame gets a trend score (EMA 9/20/50 stack, RSI, 20-bar
   slope). The weighted blend gives BUY / SELL / HOLD, and how
   many frames agree sets Strong / Standard / Lean.

   The same rule is replayed on the anchor frame's own history
   (closed candles only) so every call carries how often it was
   right before — a probability, never a guarantee.
   ============================================================ */

export type CallAction = 'BUY' | 'SELL' | 'HOLD'

export interface FrameRead {
  timeframe: Timeframe
  score: number
  direction: Direction
}

export interface CallTrack {
  /** Share of past same-rule calls that moved the called way. */
  hitRate: number
  /** Number of past calls replayed. */
  n: number
  /** How often price moved that way anyway (the "guessing" rate). */
  baseRate: number
  /** Horizon checked, e.g. "2 hours". */
  horizonLabel: string
  /** Independent samples after discounting overlapping windows. */
  nEff: number
  /** How many standard errors the hit rate sits above the guessing rate. */
  z: number
}

/**
 * proven   — past record beats guessing with z ≥ 1.96 (≈95% confidence)
 * unproven — record exists but does not clearly beat guessing
 * untested — not enough history to judge
 */
export type CallEvidence = 'proven' | 'unproven' | 'untested'

export interface HorizonCall {
  key: 'short' | 'long'
  label: string
  span: string
  action: CallAction
  strength: 'Strong' | 'Standard' | 'Lean' | null
  /** Bull-positive 0..100 blend. */
  score: number
  frames: FrameRead[]
  agree: number
  reason: string
  /** A close beyond this level cancels the call (null for HOLD). */
  invalidation: number | null
  /** For HOLD: the closes that would turn it into BUY / SELL. */
  breakUp: number | null
  breakDown: number | null
  track: CallTrack | null
  /** Whether the rule's past record proves an edge. HOLD is never "proven". */
  evidence: CallEvidence
}

export interface HorizonCalls {
  short: HorizonCall
  long: HorizonCall
}

interface Spec {
  key: 'short' | 'long'
  label: string
  span: string
  frames: { tf: Timeframe; weight: number }[]
  anchor: Timeframe
  /** Bars ahead on the anchor frame used to score the replay. */
  ahead: number
  horizonLabel: string
}

export const CALL_SPECS: Spec[] = [
  {
    key: 'short',
    label: 'Short-term',
    span: 'minutes → hours',
    frames: [
      { tf: '5m', weight: 1 },
      { tf: '15m', weight: 1.25 },
      { tf: '1H', weight: 1.5 },
    ],
    anchor: '15m',
    ahead: 8,
    horizonLabel: '2 hours',
  },
  {
    key: 'long',
    label: 'Long-term',
    span: 'days → weeks',
    frames: [
      { tf: '4H', weight: 1 },
      { tf: '1D', weight: 1.5 },
      { tf: '1W', weight: 1.25 },
    ],
    anchor: '1D',
    ahead: 5,
    horizonLabel: '5 trading days',
  },
]

export const CALL_TIMEFRAMES: Timeframe[] = Array.from(new Set(CALL_SPECS.flatMap((s) => s.frames.map((f) => f.tf))))

/** Thresholds on the bull-positive blend. Between them the call is HOLD. */
const BUY_AT = 56
const SELL_AT = 44

/** Trend score for one frame — the same read as the multi-timeframe matrix. */
export function trendScore(closes: number[]): number {
  const n = closes.length - 1
  if (n < 50) return 50
  const e9 = ema(closes, 9)
  const e20 = ema(closes, 20)
  const e50 = ema(closes, 50)
  const r = rsi(closes, 14)
  const seg = closes.slice(-20)
  const slope = (seg[seg.length - 1] - seg[0]) / (Math.abs(seg[0]) || 1)
  let score = 50
  score += e9[n] > e20[n] ? 12 : -12
  score += e20[n] > e50[n] ? 12 : -12
  score += ((r[n] || 50) - 50) * 0.5
  score += Math.sign(slope) * Math.min(Math.abs(slope) * 900, 14)
  return clamp(score, 3, 97)
}

const dirOf = (s: number): Direction => (s >= 58 ? 'BULLISH' : s <= 42 ? 'BEARISH' : 'NEUTRAL')

/**
 * Replay the single-frame rule over closed candles: at each bar, score the trend
 * with only the data available then; a BUY (score ≥ 56) is right if the close
 * `ahead` bars later is higher, a SELL (≤ 44) if it is lower.
 */
function replay(candles: Candle[], ahead: number, horizonLabel: string): CallTrack | null {
  const closes = candles.map((c) => c.close)
  let hits = 0
  let n = 0
  // Step 2 bars to keep neighbouring (overlapping) calls from inflating n.
  for (let i = 60; i + ahead < closes.length; i += STEP) {
    const s = trendScore(closes.slice(0, i + 1))
    if (s > SELL_AT && s < BUY_AT) continue
    const up = closes[i + ahead] > closes[i]
    const buy = s >= BUY_AT
    n++
    if (buy === up) hits++
  }
  if (n < 12) return null
  // Unconditional up/down share over the same bars, for the guessing rate.
  let ups = 0
  let all = 0
  for (let i = 60; i + ahead < closes.length; i += STEP) {
    all++
    if (closes[i + ahead] > closes[i]) ups++
  }
  const upShare = all ? ups / all : 0.5
  const hitRate = hits / n
  const baseRate = Math.max(upShare, 1 - upShare)
  // Calls are 2 bars apart but each is scored over `ahead` bars, so neighbouring
  // windows overlap. Discount n so overlapping calls don't count as fresh evidence.
  const nEff = Math.max(1, Math.round((n * STEP) / Math.max(STEP, ahead)))
  const se = Math.sqrt((baseRate * (1 - baseRate)) / nEff) || 1
  const z = (hitRate - baseRate) / se
  return { hitRate, n, baseRate, horizonLabel, nEff, z }
}

/** z needed to call an edge proven (two-sided ≈95%). */
const PROVEN_Z = 1.96
const STEP = 2

function evidenceOf(action: CallAction, track: CallTrack | null): CallEvidence {
  if (!track) return 'untested'
  return action !== 'HOLD' && track.z >= PROVEN_Z ? 'proven' : 'unproven'
}

function buildOne(spec: Spec, history: Partial<Record<Timeframe, Candle[]>>, k: number, fmt: (v: number) => string): HorizonCall {
  const frames: FrameRead[] = []
  let wSum = 0
  let sSum = 0
  for (const f of spec.frames) {
    const c = history[f.tf]
    if (!c || c.length < 60) continue
    const s = trendScore(c.map((x) => x.close))
    frames.push({ timeframe: f.tf, score: Math.round(s), direction: dirOf(s) })
    wSum += f.weight
    sSum += s * f.weight
  }
  const score = wSum ? sSum / wSum : 50
  const action: CallAction = !frames.length ? 'HOLD' : score >= BUY_AT ? 'BUY' : score <= SELL_AT ? 'SELL' : 'HOLD'
  const want: Direction = action === 'BUY' ? 'BULLISH' : action === 'SELL' ? 'BEARISH' : 'NEUTRAL'
  const agree = frames.filter((f) => f.direction === want).length
  const against = frames.filter((f) => f.direction !== 'NEUTRAL' && f.direction !== want).length

  let strength: HorizonCall['strength'] = null
  if (action !== 'HOLD') {
    const far = action === 'BUY' ? score >= 68 : score <= 32
    strength = far && agree === frames.length ? 'Strong' : against === 0 && agree * 2 >= frames.length ? 'Standard' : 'Lean'
  }

  // Levels from the anchor frame's last 20 closed candles (scaled to the quoted purity).
  const anchor = history[spec.anchor] ?? history[spec.frames[spec.frames.length - 1].tf]
  const recent = anchor?.slice(-20) ?? []
  const swingHigh = recent.length ? Math.max(...recent.map((c) => c.high)) * k : null
  const swingLow = recent.length ? Math.min(...recent.map((c) => c.low)) * k : null

  const list = frames.map((f) => `${f.timeframe} ${f.direction === 'BULLISH' ? 'up' : f.direction === 'BEARISH' ? 'down' : 'flat'}`).join(' · ')
  let reason: string
  let invalidation: number | null = null
  if (action === 'BUY') {
    invalidation = swingLow
    reason = `${agree}/${frames.length} timeframes point up (${list}).${against ? ' One frame still points down — treat it as a lean.' : ''}${swingLow != null ? ` A close below ${fmt(swingLow)} cancels it.` : ''}`
  } else if (action === 'SELL') {
    invalidation = swingHigh
    reason = `${agree}/${frames.length} timeframes point down (${list}).${against ? ' One frame still points up — treat it as a lean.' : ''}${swingHigh != null ? ` A close above ${fmt(swingHigh)} cancels it.` : ''}`
  } else {
    reason = frames.length
      ? `Timeframes disagree or are flat (${list}).${swingHigh != null && swingLow != null ? ` A close above ${fmt(swingHigh)} turns it to BUY; below ${fmt(swingLow)} to SELL.` : ''}`
      : 'Not enough candles loaded for these timeframes yet.'
  }

  const track = anchor && anchor.length > 80 ? replay(anchor, spec.ahead, spec.horizonLabel) : null

  return {
    key: spec.key,
    label: spec.label,
    span: spec.span,
    action,
    strength,
    score: Math.round(score),
    frames,
    agree,
    reason,
    invalidation,
    breakUp: action === 'HOLD' ? swingHigh : null,
    breakDown: action === 'HOLD' ? swingLow : null,
    track,
    evidence: evidenceOf(action, track),
  }
}

/**
 * @param history candles per timeframe (raw feed prices; the last candle may still be forming)
 * @param k       purity multiplier for quoted levels
 */
export function buildHorizonCalls(history: Partial<Record<Timeframe, Candle[]>>, k: number, precision: number): HorizonCalls {
  const fmt = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: precision, maximumFractionDigits: precision })
  // Score trends on closed candles only, so a call doesn't flicker inside a forming bar.
  const closed: Partial<Record<Timeframe, Candle[]>> = {}
  for (const [tf, c] of Object.entries(history) as [Timeframe, Candle[]][]) closed[tf] = c.slice(0, -1)
  return {
    short: buildOne(CALL_SPECS[0], closed, k, fmt),
    long: buildOne(CALL_SPECS[1], closed, k, fmt),
  }
}
