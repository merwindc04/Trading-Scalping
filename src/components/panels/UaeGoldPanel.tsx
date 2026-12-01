import { useEffect, useState } from 'react'
import { marketData } from '@/lib/providers/LiveMarketDataProvider'
import { fmt, fmtSigned } from '@/lib/format'
import { useAppStore, type Purity } from '@/store/appStore'
import { ensureUaeRates, onUaeRatesChange, shopPrice, karatRatio, AED_PER_GRAM_PER_USD_OZ, USD_AED, type Karat } from '@/lib/uaeBoard'

/* ============================================================
   UAE Gold module (spec §26)

   LIVE price = true XAU/USD spot × 3.6725 ÷ 31.1035 per gram, lower
   karats by gold content — the same basis as livepriceofgold.com's
   Abu Dhabi page. The Dubai Jewellery Group shop board (what UAE /
   Abu Dhabi gold shops display, incl. their margin) is shown next to
   it as a reference, with the margin over spot.
   ============================================================ */

const KARATS: Karat[] = ['24K', '22K', '21K', '18K']

interface GoldState {
  spot: number
  daily: number
  weekly: number
  monthly: number
}

const gstTime = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export function UaeGoldPanel() {
  const [g, setG] = useState<GoldState | null>(null)
  const [ccy, setCcy] = useState<'AED' | 'USD'>('AED')
  const [, setRatesTick] = useState(0)
  const { purity, setPurity, symbol, setSymbol } = useAppStore()
  // Selecting a karat drives the chart, forecast and signal panel (AED/g at that purity).
  const pick = (k: string) => {
    setPurity(k as Purity)
    if (symbol !== 'XAUAED') setSymbol('XAUAED')
  }
  const active = symbol === 'XAUAED' ? purity : null

  useEffect(() => onUaeRatesChange(() => setRatesTick((n) => n + 1)), [])

  useEffect(() => {
    let alive = true
    // Daily candles give clean day / week / month reference points.
    const load = () => {
      ensureUaeRates().then(() => alive && setRatesTick((n) => n + 1))
      marketData.getHistory('XAUUSD', '1D', 45).then((c) => {
        if (!alive || c.length < 2) return
        const closes = c.map((x) => x.close)
        const last = closes[closes.length - 1]
        const ago = (n: number) => closes[closes.length - 1 - n] ?? closes[0]
        const pct = (base: number) => ((last - base) / base) * 100
        setG({ spot: last, daily: pct(ago(1)), weekly: pct(ago(7)), monthly: pct(ago(30)) })
      })
    }
    load()
    // Keep the live UAE gold rate current.
    const id = window.setInterval(load, 20000)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [])

  const shopOf = (k: Karat) => shopPrice(k, g?.spot ?? null)
  const toCcy = (aed: number) => (ccy === 'AED' ? aed : aed / USD_AED)
  const liveAed = (k: Karat) => (g == null ? 0 : g.spot * AED_PER_GRAM_PER_USD_OZ * karatRatio(k))
  const headK = (active ?? '24K') as Karat
  const headShop = shopOf(headK)
  const boardVal = headShop?.value
  const margin = g == null || !boardVal ? null : boardVal - liveAed(headK)
  const marginPct = margin == null ? null : (margin / liveAed(headK)) * 100

  return (
    <div className="panel p-3">
      <div className="mb-2.5 flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-400">UAE Gold</span>
          <span
            className="rounded bg-gold-500/[0.1] px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-wide text-gold-200"
            title="Live international spot converted at the AED peg — the market price per gram"
          >
            Live spot
          </span>
        </div>
        <div className="flex rounded-md border border-white/[0.06] bg-base-800 p-0.5">
          {(['AED', 'USD'] as const).map((c) => (
            <button
              key={c}
              onClick={() => setCcy(c)}
              className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${ccy === c ? 'bg-white/[0.08] text-gold-200' : 'text-ink-500'}`}
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      {/* Headline: live spot price per gram, shop board as reference */}
      <div className="mb-2 rounded-lg border border-gold-500/15 bg-gradient-to-br from-gold-500/[0.08] to-transparent px-2.5 py-2">
        <div className="flex items-baseline justify-between">
          <span className="text-[10px] uppercase tracking-wide text-ink-500">{headK} · per gram · live spot</span>
          <span className="nums text-[9px] text-ink-500">{ccy}</span>
        </div>
        <div className="mt-0.5 flex items-baseline gap-1.5">
          <span className="nums gold-text text-2xl font-bold">{fmt(toCcy(liveAed(headK)), 2)}</span>
          <span className="text-[10px] font-medium text-ink-500">{ccy}/g</span>
        </div>
        {boardVal != null && margin != null && headShop && (
          <div
            className="mt-1 text-[9.5px] leading-snug text-ink-400"
            title={`Dubai Jewellery Group suggested retail rate — the price on UAE / Abu Dhabi shop boards${headShop.estimated ? `. Estimated now from the last official board (${fmt(headShop.official, 2)} AED/g) moved with spot; DJG rounds to 0.25 AED` : ''}`}
          >
            Shop board (DJG){headShop.estimated ? ' est.' : ''}: <span className="nums font-semibold text-ink-200">{fmt(toCcy(boardVal), 2)}</span>
            <span className="nums text-ink-500">
              {' '}
              · {fmtSigned(toCcy(margin))} ({fmtSigned(marginPct ?? 0)}%) vs spot
            </span>
            <span className="text-ink-500">
              {' '}
              · {headShop.estimated ? 'last official ' : ''}
              {gstTime(headShop.seenAt)} GST
            </span>
          </div>
        )}
      </div>

      {/* Karat grid */}
      <div className="grid grid-cols-2 gap-1.5">
        {KARATS.map((k) => (
          <button
            key={k}
            onClick={() => pick(k)}
            title={`Chart gold in AED/g at ${k} (live spot)${shopOf(k) ? ` · shop board ${fmt(shopOf(k)!.value, 2)} AED${shopOf(k)!.estimated ? ' (est.)' : ''}` : ''}`}
            aria-pressed={active === k}
            className={'rounded-md px-2 py-1.5 text-left transition-colors ' + (active === k ? 'bg-gold-500/[0.12] ring-1 ring-gold-500/40' : 'bg-base-800 hover:bg-base-750')}
          >
            <div className="text-[9px] uppercase tracking-wide text-ink-500">{k}</div>
            <div className="nums text-[13px] font-semibold text-gold-100">{fmt(toCcy(liveAed(k)), 2)}</div>
            <div className="nums text-[8px] text-ink-500">{shopOf(k) ? `shop ${fmt(toCcy(shopOf(k)!.value), 2)}${shopOf(k)!.estimated ? ' est.' : ''}` : `${ccy}/g`}</div>
          </button>
        ))}
      </div>

      {/* Daily / Weekly / Monthly change */}
      <div className="mt-2 grid grid-cols-3 gap-1.5">
        <Change label="Day" value={g?.daily} />
        <Change label="Week" value={g?.weekly} />
        <Change label="Month" value={g?.monthly} />
      </div>
      <p className="mt-2 text-[8.5px] leading-snug text-ink-500">
        Live = XAU/USD live spot (Kitco; Swissquote backup) × 3.6725 ÷ 31.1035 per gram; 22K/21K/18K by gold content. Shop = Dubai Jewellery Group board, the price on
        UAE shop boards incl. retail margin. Both exclude making charges and 5% VAT.
      </p>
    </div>
  )
}

function Change({ label, value }: { label: string; value?: number }) {
  const v = value ?? 0
  const up = v >= 0
  const color = value == null ? 'var(--color-ink-500)' : up ? 'var(--color-bull-400)' : 'var(--color-bear-400)'
  return (
    <div className="rounded-md bg-base-800 px-1 py-1.5 text-center">
      <div className="text-[8px] uppercase tracking-wide text-ink-500">{label}</div>
      <div className="nums text-[11px] font-semibold" style={{ color }}>
        {value == null ? '—' : `${fmtSigned(v)}%`}
      </div>
    </div>
  )
}
