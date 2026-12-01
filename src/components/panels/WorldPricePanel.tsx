import { useEffect, useState } from 'react'
import { Globe2 } from 'lucide-react'
import { marketData } from '@/lib/providers/LiveMarketDataProvider'
import { fmt, fmtSigned } from '@/lib/format'
import { ensureUaeRates, onUaeRatesChange, shopPrice, USD_AED, GRAMS_PER_OZ, KARAT_FINENESS, type Karat } from '@/lib/uaeBoard'

/* ============================================================
   World vs Abu Dhabi — side-by-side comparison

   World  = international spot gold (XAU/USD), the wholesale market
            price, converted at the fixed AED peg (3.6725).
   Abu Dhabi = the Dubai Jewellery Group shop board — the price on
            UAE / Abu Dhabi gold-shop boards (before making charges
            and 5% VAT).
   Shown in AED and USD, per gram / ounce / tola / kilogram, by karat.
   Read-only: it does not change the chart or any analysis.
   ============================================================ */

const KARATS: Karat[] = ['24K', '22K', '21K', '18K']
const UNITS = [
  { key: 'g', label: 'Gram', grams: 1 },
  { key: 'oz', label: 'Ounce', grams: GRAMS_PER_OZ },
  { key: 'tola', label: 'Tola', grams: 11.6638 },
  { key: 'kg', label: 'Kg', grams: 1000 },
] as const
type UnitKey = (typeof UNITS)[number]['key']

const PREFS_KEY = 'aurumpulse-world-price-v1'

function readPrefs(): { unit: UnitKey; karat: Karat } {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null')
    if (v && UNITS.some((u) => u.key === v.unit) && KARATS.includes(v.karat)) return v
  } catch {
    /* defaults */
  }
  return { unit: 'g', karat: '24K' }
}

const gstTime = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export function WorldPricePanel() {
  const [spot, setSpot] = useState<{ price: number; dayPct: number; at: number } | null>(null)
  const [prefs, setPrefs] = useState(readPrefs)
  const [, setTick] = useState(0)

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    } catch {
      /* not remembered */
    }
  }, [prefs])

  useEffect(() => onUaeRatesChange(() => setTick((n) => n + 1)), [])

  useEffect(() => {
    let alive = true
    const load = () => {
      ensureUaeRates().then(() => alive && setTick((n) => n + 1))
      marketData
        .getHistory('XAUUSD', '1D', 3)
        .then((c) => {
          if (!alive || !c.length) return
          const last = c[c.length - 1]
          const prev = c[c.length - 2]
          setSpot({ price: last.close, dayPct: prev ? ((last.close - prev.close) / prev.close) * 100 : 0, at: Date.now() })
        })
        .catch(() => {
          /* keeps the last price */
        })
    }
    load()
    const id = window.setInterval(load, 10_000)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [])

  const unit = UNITS.find((u) => u.key === prefs.unit)!
  const k = prefs.karat
  const shop = shopPrice(k, spot?.price ?? null)
  const board = shop?.value ?? null

  // World: spot per troy ounce → per unit, scaled by gold content for lower karats.
  const worldUsd = spot ? (spot.price / GRAMS_PER_OZ) * unit.grams * KARAT_FINENESS[k] : null
  const worldAed = worldUsd != null ? worldUsd * USD_AED : null
  // Abu Dhabi shop board is AED per gram.
  const adAed = board != null ? board * unit.grams : null
  const adUsd = adAed != null ? adAed / USD_AED : null
  const diffAed = adAed != null && worldAed != null ? adAed - worldAed : null
  const diffUsd = adUsd != null && worldUsd != null ? adUsd - worldUsd : null
  const diffPct = diffAed != null && worldAed ? (diffAed / worldAed) * 100 : null
  const dp = unit.key === 'kg' ? 0 : 2

  return (
    <section className="panel p-3" aria-label="World and Abu Dhabi gold price comparison">
      <header className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-400">
          <Globe2 size={13} className="text-gold-300" /> World vs Abu Dhabi
        </h3>
        {spot && (
          <span className={`nums text-[10px] font-semibold ${spot.dayPct >= 0 ? 'text-[var(--color-bull-400)]' : 'text-[var(--color-bear-400)]'}`} title="World spot change vs yesterday's close">
            {fmtSigned(spot.dayPct)}%
          </span>
        )}
      </header>

      {/* World spot headline */}
      <div className="mb-2 rounded-lg border border-white/[0.06] bg-base-800/60 px-2.5 py-2">
        <div className="text-[9px] uppercase tracking-wide text-ink-500">World spot · XAU/USD · per troy ounce</div>
        <div className="nums mt-0.5 text-xl font-bold text-ink-100">{spot ? `$${fmt(spot.price, 2)}` : '—'}</div>
        <div className="nums text-[10px] text-ink-400">{spot ? `AED ${fmt(spot.price * USD_AED, 2)} / oz` : ''}</div>
      </div>

      {/* Unit + karat */}
      <div className="mb-2 flex gap-1.5">
        <div className="flex flex-1 rounded-md bg-base-800 p-0.5" role="group" aria-label="Unit">
          {UNITS.map((u) => (
            <button
              key={u.key}
              type="button"
              onClick={() => setPrefs((p) => ({ ...p, unit: u.key }))}
              aria-pressed={prefs.unit === u.key}
              className={`flex-1 rounded px-1 py-0.5 text-[9.5px] font-semibold ${prefs.unit === u.key ? 'bg-white/[0.08] text-gold-200' : 'text-ink-500 hover:text-ink-300'}`}
            >
              {u.label}
            </button>
          ))}
        </div>
        <div className="flex rounded-md bg-base-800 p-0.5" role="group" aria-label="Karat">
          {KARATS.map((kk) => (
            <button
              key={kk}
              type="button"
              onClick={() => setPrefs((p) => ({ ...p, karat: kk }))}
              aria-pressed={k === kk}
              className={`rounded px-1 py-0.5 text-[9.5px] font-semibold ${k === kk ? 'bg-white/[0.08] text-gold-200' : 'text-ink-500 hover:text-ink-300'}`}
            >
              {kk}
            </button>
          ))}
        </div>
      </div>

      {/* Comparison table */}
      <table className="nums w-full text-[10.5px]">
        <thead>
          <tr className="text-[8.5px] uppercase tracking-wider text-ink-500">
            <th className="pb-1 text-left font-semibold">
              {k} · per {unit.label.toLowerCase()}
            </th>
            <th className="pb-1 text-right font-semibold">AED</th>
            <th className="pb-1 text-right font-semibold">USD</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-white/[0.05]">
            <td className="py-1.5 text-ink-300" title="International spot (wholesale) price, converted at the fixed 3.6725 peg">
              World spot
            </td>
            <td className="py-1.5 text-right font-semibold text-ink-100">{worldAed != null ? fmt(worldAed, dp) : '—'}</td>
            <td className="py-1.5 text-right font-semibold text-ink-100">{worldUsd != null ? fmt(worldUsd, dp) : '—'}</td>
          </tr>
          <tr className="border-t border-white/[0.05]">
            <td
              className="py-1.5 text-ink-300"
              title={`Dubai Jewellery Group suggested retail rate — the board price in UAE / Abu Dhabi gold shops${shop?.estimated ? `. Estimated from the last official board (${fmt(shop.official, 2)} AED/g at ${gstTime(shop.seenAt)} GST) moved with spot since; DJG rounds to 0.25 AED` : ''}`}
            >
              Abu Dhabi shop{shop?.estimated && <span className="ml-1 text-[9px] text-ink-500">est.</span>}
            </td>
            <td className="py-1.5 text-right font-semibold text-gold-100">{adAed != null ? fmt(adAed, dp) : '—'}</td>
            <td className="py-1.5 text-right font-semibold text-gold-100">{adUsd != null ? fmt(adUsd, dp) : '—'}</td>
          </tr>
          <tr className="border-t border-white/[0.05]">
            <td className="py-1.5 text-ink-400">
              Difference
              {diffPct != null && (
                <span className="ml-1 text-[9.5px]" style={{ color: diffPct >= 0 ? 'var(--color-neutral-400)' : 'var(--color-bull-400)' }}>
                  ({fmtSigned(diffPct)}%)
                </span>
              )}
            </td>
            <td className="py-1.5 text-right text-ink-300">{diffAed != null ? fmtSigned(diffAed, dp) : '—'}</td>
            <td className="py-1.5 text-right text-ink-300">{diffUsd != null ? fmtSigned(diffUsd, dp) : '—'}</td>
          </tr>
        </tbody>
      </table>

      <p className="mt-2 text-[8.5px] leading-snug text-ink-500">
        World = XAU/USD live spot (Kitco; Swissquote backup), lower karats by gold content. Abu Dhabi = Dubai Jewellery Group shop board
        {shop ? (shop.estimated ? ` — estimated now from the last official board (${fmt(shop.official * (unit.grams), dp)} AED, ${gstTime(shop.seenAt)} GST) moved with spot` : ` (${gstTime(shop.seenAt)} GST)`) : ' (loading…)'}, before making charges and 5% VAT. AED peg 3.6725
        · 1 oz = 31.1035 g · 1 tola = 11.6638 g.
      </p>
    </section>
  )
}
