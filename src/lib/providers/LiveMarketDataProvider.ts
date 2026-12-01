import type { Candle, Timeframe } from '@/types/market'
import { ASSETS } from '@/lib/assets'
import type { CandleListener, MarketDataProvider, Quote, SourceInfo } from './MarketDataProvider'
import { DemoMarketDataProvider, demoMarketData } from './DemoMarketDataProvider'
import { ensureUaeRates, spotBasis, getUaeRates, AED_PER_GRAM_PER_USD_OZ } from '@/lib/uaeBoard'

/* ============================================================
   LiveMarketDataProvider

   Real market data in the browser with no API key and no proxy,
   via Binance's public market-data host (data-api.binance.vision):

     • XAUUSD → PAXGUSDT  (PAX Gold — redeemable 1:1 for a troy
       ounce of physical gold, so it tracks spot gold live)
     • BTCUSD → BTCUSDT,  ETHUSD → ETHUSDT

   History comes from REST klines; the forming bar streams over a
   WebSocket. Anything not mapped (silver, forex, indices), or any
   symbol whose live fetch fails (network / region block), falls
   back transparently to the demo feed — the app never breaks, and
   the LIVE / DEMO badge always reflects the truth per symbol.

   To add true spot XAU/USD, forex and indices, drop in a keyed
   provider (Twelve Data, Polygon…) behind this same interface.
   ============================================================ */

const REST = 'https://data-api.binance.vision/api/v3/klines'
const WS = 'wss://data-stream.binance.vision/ws'

// Abu Dhabi / UAE gold rate = spot (USD/troy-oz) → AED per gram at
// live spot (see lib/uaeBoard.ts): spot × 3.6725 ÷ 31.1035, lower karats by gold content.

/** Each app symbol → its Binance source + optional linear price transform. */
const SYMBOL_MAP: Record<string, { binance: string; aed?: boolean }> = {
  XAUAED: { binance: 'PAXGUSDT', aed: true },
  XAUUSD: { binance: 'PAXGUSDT' },
  BTCUSD: { binance: 'BTCUSDT' },
  ETHUSD: { binance: 'ETHUSDT' },
}

const INTERVAL_MAP: Record<Timeframe, string> = {
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1H': '1h',
  '4H': '4h',
  '1D': '1d',
  '1W': '1w',
  '1MO': '1M',
}

const CACHE_TTL_MS = 9000
const FETCH_TIMEOUT_MS = 7000

// True XAU spot (no key, CORS-enabled) — used to calibrate the PAXG candle
// level to the real spot-gold price the UAE market quotes against.
const GOLD_API = 'https://api.gold-api.com/price/XAU'
// Kitco's public live spot quote (CORS-enabled, matches broker spot) — preferred.
const KITCO_URL = 'https://proxy.kitco.com/getPM?symbol=AU&currency=USD'
const KITCO_TTL_MS = 15000
const SPOT_TTL_MS = 20000
const PAXG = 'PAXGUSDT'
const DEEP_TTL_MS = 10 * 60 * 1000

export class LiveMarketDataProvider implements MarketDataProvider {
  readonly sourceLabel = 'LIVE · spot-calibrated gold'
  readonly isDemo = false

  private demo: DemoMarketDataProvider
  private status = new Map<string, 'live' | 'demo'>()
  private cache = new Map<string, { t: number; candles: Candle[] }>()
  // Cached true XAU spot + a shared in-flight fetch to avoid hammering the API.
  private xauSpot: { t: number; price: number } | null = null
  private xauInflight: Promise<number | null> | null = null
  // Per-symbol multiplier that shifts PAXG onto true XAU spot (applied to ticks too).
  private spotCal = new Map<string, number>()
  // Where the PAXG→spot calibration came from (shown in the data-source info).
  private calSource: 'kitco' | 'swissquote' | 'gold-api' | 'none' = 'none'
  private kitco: { t: number; price: number } | null = null
  private kitcoInflight: Promise<number | null> | null = null
  // Deep (paged) history for edge testing, keyed by Binance symbol.
  private deepCache = new Map<string, { t: number; candles: Candle[] }>()

  constructor(demo: DemoMarketDataProvider) {
    this.demo = demo
  }

  /**
   * Kitco live XAU/USD spot (mid of bid/ask), cached ~15 s and de-duplicated.
   * Response is one CSV line: AU,USD,OUNCE,<NY time>,bid,mid,ask,change,change%,low,high
   */
  private async fetchKitcoSpot(): Promise<number | null> {
    if (this.kitco && Date.now() - this.kitco.t < KITCO_TTL_MS) return this.kitco.price
    if (this.kitcoInflight) return this.kitcoInflight
    this.kitcoInflight = (async () => {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
      try {
        const res = await fetch(KITCO_URL, { signal: ctrl.signal, cache: 'no-store' })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const parts = (await res.text()).trim().split(',')
        if (parts[0] !== 'AU' || parts[1] !== 'USD') throw new Error('unexpected Kitco format')
        const bid = Number(parts[4])
        const ask = Number(parts[6])
        const price = bid > 100 && ask >= bid ? (bid + ask) / 2 : Number(parts[5])
        if (!(price > 100)) throw new Error('bad Kitco price')
        this.kitco = { t: Date.now(), price }
        return price
      } catch {
        // Keep a recent good value for a while rather than dropping to a worse source.
        return this.kitco && Date.now() - this.kitco.t < 10 * 60 * 1000 ? this.kitco.price : null
      } finally {
        clearTimeout(timer)
        this.kitcoInflight = null
      }
    })()
    return this.kitcoInflight
  }

  /** Fetch true XAU spot (USD/oz), cached ~20s, de-duplicated across callers. */
  private async fetchXauSpot(): Promise<number | null> {
    if (this.xauSpot && Date.now() - this.xauSpot.t < SPOT_TTL_MS) return this.xauSpot.price
    if (this.xauInflight) return this.xauInflight
    this.xauInflight = (async () => {
      try {
        const data = (await fetchJSON(GOLD_API)) as { price?: number }
        const price = Number(data?.price)
        if (!Number.isFinite(price) || price <= 0) return null
        this.xauSpot = { t: Date.now(), price }
        return price
      } catch {
        return null
      } finally {
        this.xauInflight = null
      }
    })()
    return this.xauInflight
  }

  getStatus(symbol: string): 'live' | 'demo' {
    return this.status.get(symbol) ?? (SYMBOL_MAP[symbol] ? 'live' : 'demo')
  }

  getSourceInfo(symbol: string): SourceInfo {
    const mapped = SYMBOL_MAP[symbol]
    if (!mapped || this.getStatus(symbol) === 'demo') {
      return {
        mode: 'demo',
        feeds: ['Simulated demo feed (seeded)'],
        note: mapped ? 'Live feed unreachable from this network — showing simulated data.' : 'No free live feed for this symbol — simulated data only.',
      }
    }
    if (mapped.binance === PAXG) {
      const cal = this.spotCal.get(symbol)
      const calibrated = cal != null && cal !== 1
      return {
        mode: 'live',
        feeds: [
          'Binance PAXG/USDT — live candles & tape',
          !calibrated ? 'XAU spot calibration unavailable (PAXG level used)' : this.calSource === 'kitco' ? 'Kitco live XAU/USD — spot calibration' : this.calSource === 'swissquote' ? 'Swissquote XAU/USD — recorded PAXG gap (backup)' : 'gold-api.com XAU spot — level calibration (fallback)',
          ...(symbol === 'XAUAED' ? ['Live spot × USD/AED peg 3.6725 ÷ 31.1035 g/oz', 'Dubai Jewellery Group shop board — shown as reference'] : []),
        ],
        spotCalibrated: calibrated,
        spotPrice: this.calSource === 'kitco' ? this.kitco?.price : this.calSource === 'swissquote' ? getUaeRates()?.spot?.xauUsd : this.xauSpot?.price,
        spotAt: this.calSource === 'kitco' ? this.kitco?.t : this.calSource === 'swissquote' && getUaeRates()?.spot ? Date.parse(getUaeRates()!.spot!.at) : this.xauSpot?.t,
        note: 'PAXG trades 24/7; moves while the spot market is closed are token moves, not spot.',
      }
    }
    return { mode: 'live', feeds: [`Binance ${mapped.binance} — live candles & tape`] }
  }

  private precisionFor(symbol: string): number {
    return ASSETS[symbol]?.precision ?? 2
  }

  async getHistory(symbol: string, timeframe: Timeframe, count: number): Promise<Candle[]> {
    const mapped = SYMBOL_MAP[symbol]
    if (!mapped) {
      this.status.set(symbol, 'demo')
      return this.demo.getHistory(symbol, timeframe, count)
    }

    const key = `${symbol}|${timeframe}`
    const cached = this.cache.get(key)
    if (cached && Date.now() - cached.t < CACHE_TTL_MS && cached.candles.length >= count) {
      return cached.candles.slice(-count).map((c) => ({ ...c }))
    }

    try {
      const want = Math.min(Math.max(count, 480), 1000)
      const url = `${REST}?symbol=${mapped.binance}&interval=${INTERVAL_MAP[timeframe]}&limit=${want}`
      const raw = (await fetchJSON(url)) as unknown[][]
      const p = this.precisionFor(symbol)
      const f = mapped.aed ? AED_PER_GRAM_PER_USD_OZ : 1

      // For gold, calibrate PAXG onto true XAU spot so the level matches the
      // real Abu Dhabi / spot-gold quote. In order of preference:
      //   1. Kitco live XAU/USD (browser-readable) ÷ PAXG last close
      //   2. the PAXG→spot gap recorded against Swissquote by the rates job
      //   3. gold-api.com spot ÷ PAXG last close (reads ~0.7% high at times)
      let cal = 1
      if (mapped.binance === PAXG) {
        const paxgLast = Number(raw[raw.length - 1]?.[4])
        const kitco = paxgLast > 0 ? await this.fetchKitcoSpot() : null
        let basis: number | null = null
        let xau: number | null = null
        if (kitco) cal = kitco / paxgLast
        else {
          await ensureUaeRates()
          basis = spotBasis()
          if (basis) cal = basis
          else {
            xau = await this.fetchXauSpot()
            if (xau && paxgLast > 0) cal = xau / paxgLast
          }
        }
        // Sanity: PAXG never sits more than a few % from spot.
        if (cal < 0.97 || cal > 1.03) cal = 1
        this.calSource = cal === 1 ? 'none' : kitco ? 'kitco' : basis ? 'swissquote' : xau ? 'gold-api' : 'none'
        this.spotCal.set(symbol, cal)
      }

      const m = f * cal
      const candles: Candle[] = raw.map((k) => ({
        time: Math.floor(Number(k[0]) / 1000),
        open: round(Number(k[1]) * m, p),
        high: round(Number(k[2]) * m, p),
        low: round(Number(k[3]) * m, p),
        close: round(Number(k[4]) * m, p),
        volume: Number(k[5]),
      }))
      if (candles.length < 20) throw new Error('insufficient live candles')
      this.cache.set(key, { t: Date.now(), candles })
      this.status.set(symbol, 'live')
      return candles.slice(-count).map((c) => ({ ...c }))
    } catch {
      // Region block, offline, rate-limit — degrade gracefully to demo.
      this.status.set(symbol, 'demo')
      return this.demo.getHistory(symbol, timeframe, count)
    }
  }

  /** Up to `bars` closed+forming candles by paging the REST endpoint backwards. Cached 10 min. */
  async getDeepHistory(symbol: string, timeframe: Timeframe, bars: number): Promise<Candle[]> {
    const mapped = SYMBOL_MAP[symbol]
    if (!mapped) return this.getHistory(symbol, timeframe, Math.min(bars, 1000))
    const key = `${mapped.binance}|${timeframe}|${bars}`
    const hit = this.deepCache.get(key)
    if (hit && Date.now() - hit.t < DEEP_TTL_MS) return hit.candles
    try {
      let rows: unknown[][] = []
      let end: number | undefined
      while (rows.length < bars) {
        const url = `${REST}?symbol=${mapped.binance}&interval=${INTERVAL_MAP[timeframe]}&limit=1000${end ? `&endTime=${end}` : ''}`
        const page = (await fetchJSON(url)) as unknown[][]
        if (!page.length) break
        rows = page.concat(rows)
        end = Number(page[0][0]) - 1
        if (page.length < 1000) break
      }
      const candles: Candle[] = rows.slice(-bars).map((k) => ({
        time: Math.floor(Number(k[0]) / 1000),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]),
      }))
      if (candles.length < 20) throw new Error('insufficient deep history')
      this.deepCache.set(key, { t: Date.now(), candles })
      return candles
    } catch {
      return this.getHistory(symbol, timeframe, Math.min(bars, 1000))
    }
  }

  async getQuote(symbol: string): Promise<Quote> {
    const hist = await this.getHistory(symbol, '1H', 30)
    const last = hist[hist.length - 1]
    const prev = hist[hist.length - 25] ?? hist[0]
    return { symbol, price: last.close, changePct: ((last.close - prev.close) / prev.close) * 100, time: last.time }
  }

  subscribe(symbol: string, timeframe: Timeframe, listener: CandleListener): () => void {
    const mapped = SYMBOL_MAP[symbol]
    if (!mapped || this.status.get(symbol) === 'demo') {
      return this.demo.subscribe(symbol, timeframe, listener)
    }

    const p = this.precisionFor(symbol)
    const factor = () => (mapped.aed ? AED_PER_GRAM_PER_USD_OZ : 1)
    const stream = `${mapped.binance.toLowerCase()}@kline_${INTERVAL_MAP[timeframe]}`
    let ws: WebSocket | null = null
    let demoUnsub: (() => void) | null = null
    let closedByUs = false
    let lastBarTime = 0

    const startDemoFallback = () => {
      if (demoUnsub || closedByUs) return
      this.status.set(symbol, 'demo')
      demoUnsub = this.demo.subscribe(symbol, timeframe, listener)
    }

    try {
      ws = new WebSocket(`${WS}/${stream}`)
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data as string)
          const k = msg.k
          if (!k) return
          const time = Math.floor(Number(k.t) / 1000)
          // Apply the latest spot calibration so live ticks stay on true XAU spot.
          const m = factor() * (this.spotCal.get(symbol) ?? 1)
          const candle: Candle = {
            time,
            open: round(Number(k.o) * m, p),
            high: round(Number(k.h) * m, p),
            low: round(Number(k.l) * m, p),
            close: round(Number(k.c) * m, p),
            volume: Number(k.v),
          }
          const isNewBar = lastBarTime !== 0 && time > lastBarTime
          lastBarTime = time
          // Keep the history cache's last bar in sync so refreshes stay current.
          const cached = this.cache.get(`${symbol}|${timeframe}`)
          if (cached) {
            const arr = cached.candles
            if (arr.length && arr[arr.length - 1].time === time) arr[arr.length - 1] = candle
            else if (arr.length && time > arr[arr.length - 1].time) arr.push(candle)
          }
          listener(candle, isNewBar)
        } catch {
          /* ignore malformed frame */
        }
      }
      ws.onerror = () => startDemoFallback()
      ws.onclose = () => {
        if (!closedByUs) startDemoFallback()
      }
    } catch {
      startDemoFallback()
    }

    return () => {
      closedByUs = true
      if (ws) {
        ws.onmessage = null
        ws.onerror = null
        ws.onclose = null
        try {
          ws.close()
        } catch {
          /* noop */
        }
      }
      if (demoUnsub) demoUnsub()
    }
  }
}

async function fetchJSON(url: string): Promise<unknown> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

function round(v: number, p: number): number {
  const f = Math.pow(10, p)
  return Math.round(v * f) / f
}

/** Singleton the app talks to: live where possible, demo everywhere else. */
export const marketData: MarketDataProvider = new LiveMarketDataProvider(demoMarketData)
