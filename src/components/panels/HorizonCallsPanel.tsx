import { TrendingUp, TrendingDown, PauseCircle } from 'lucide-react'
import type { Analysis } from '@/lib/analyze'
import type { CallAction, HorizonCall } from '@/lib/engines/horizonCalls'

/* ============================================================
   Trade calls — short-term and long-term BUY / SELL / HOLD.

   Read-only. Shows which way each horizon leans, how many
   timeframes agree, the level that cancels the call, and how
   often the same rule was right before on that market.
   ============================================================ */

const TONE: Record<CallAction, { color: string; soft: string; icon: typeof TrendingUp }> = {
  BUY: { color: 'var(--color-bull-400)', soft: 'color-mix(in oklab, var(--color-bull-500) 15%, transparent)', icon: TrendingUp },
  SELL: { color: 'var(--color-bear-400)', soft: 'color-mix(in oklab, var(--color-bear-500) 15%, transparent)', icon: TrendingDown },
  HOLD: { color: 'var(--color-neutral-400)', soft: 'color-mix(in oklab, var(--color-neutral-500) 13%, transparent)', icon: PauseCircle },
}

const frameTone = (d: string) => (d === 'BULLISH' ? 'var(--color-bull-400)' : d === 'BEARISH' ? 'var(--color-bear-400)' : 'var(--color-ink-500)')

export function HorizonCallsPanel({ analysis }: { analysis: Analysis }) {
  const { short, long } = analysis.calls
  const validated = analysis.signal.action !== 'WAIT'
  return (
    <section className="panel p-3" aria-label="Short-term and long-term trade calls">
      <header className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-400">Trade calls</h3>
        <span className="text-[9px] text-ink-500">trend read · closed candles</span>
      </header>
      <div className="grid grid-cols-2 gap-2">
        <CallCard call={short} />
        <CallCard call={long} />
      </div>
      <p className="mt-2 text-[8.5px] leading-snug text-ink-500">
        {validated
          ? `The main signal (${analysis.signal.headline}) has passed its proven-edge checks on ${analysis.timeframe}.`
          : `The main signal below stays on WAIT until an edge is proven on ${analysis.timeframe}; these calls show the trend lean meanwhile.`}{' '}
        The ladder shows the next close that would make each call BUY, HOLD or SELL (same trend rule, every timeframe closing at that price). Hit rate = how often the same rule moved the called way before, vs. the rate you'd get by always guessing the more common direction. A call is tagged
        Proven only when that margin is statistically clear (~95%); Unproven calls describe the trend but are not trade triggers. Probabilities, not
        guarantees; use the stop level.
      </p>
    </section>
  )
}

function CallCard({ call }: { call: HorizonCall }) {
  const t = TONE[call.action]
  const Icon = t.icon
  const tr = call.track
  const edge = tr ? Math.round((tr.hitRate - tr.baseRate) * 100) : null
  const level = call.action === 'HOLD' ? null : call.invalidation
  return (
    <div className="rounded-lg border border-white/[0.06] px-2.5 py-2" style={{ background: `linear-gradient(150deg, ${t.soft}, transparent 75%)` }} title={call.reason}>
      <div className="flex items-baseline justify-between gap-1">
        <span className="text-[9.5px] font-semibold uppercase tracking-wide text-ink-400">{call.label}</span>
        <span className="text-[8px] text-ink-500">{call.span}</span>
      </div>
      <div className="mt-1 flex items-center gap-1.5">
        <Icon size={17} strokeWidth={2.3} style={{ color: t.color }} aria-hidden />
        <span className="text-lg font-bold tracking-tight" style={{ color: t.color }}>
          {call.action}
        </span>
        {call.strength && (
          <span className="rounded px-1 py-0.5 text-[8.5px] font-semibold" style={{ background: t.soft, color: t.color }}>
            {call.strength}
          </span>
        )}
        {call.action !== 'HOLD' && <EvidenceTag call={call} />}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-1.5 text-[9px] font-semibold">
        {call.frames.map((f) => (
          <span key={f.timeframe} className="nums" style={{ color: frameTone(f.direction) }}>
            {f.timeframe} {f.direction === 'BULLISH' ? '▲' : f.direction === 'BEARISH' ? '▼' : '•'}
          </span>
        ))}
        <span className="nums font-normal text-ink-500">· {call.score}/100</span>
      </div>
      <Ladder call={call} />
      {level != null && (
        <div className="nums mt-1 text-[9px] leading-snug text-ink-400">
          Stop: cancel on close {call.action === 'BUY' ? 'below' : 'above'} <span className="text-ink-200">{fmtLevel(level)}</span>
        </div>
      )}
      <div className="nums mt-0.5 text-[9px] text-ink-500">
        {tr ? (
          <>
            Right {Math.round(tr.hitRate * 100)}% of {tr.n} past calls over {tr.horizonLabel}
            <span style={{ color: edge != null && edge > 0 ? 'var(--color-bull-400)' : 'var(--color-ink-500)' }}>
              {' '}
              ({edge != null && edge >= 0 ? '+' : ''}
              {edge} vs guessing)
            </span>
          </>
        ) : (
          'Track record: not enough history yet'
        )}
      </div>
    </div>
  )
}

/**
 * BUY / HOLD / SELL zones for the next close. The zone the price is in now is
 * highlighted, so all three outcomes are visible — not only the current call.
 */
function Ladder({ call }: { call: HorizonCall }) {
  const { price, buyAbove, sellBelow, reachPct } = call.ladder
  if (!price) return <div className="mt-1 text-[9px] text-ink-500">Waiting for data</div>
  const up = price * (1 + reachPct / 100) * 0.9999
  const down = price * (1 - reachPct / 100) * 1.0001
  const sellEverywhere = sellBelow != null && sellBelow >= up
  const buyEverywhere = buyAbove != null && buyAbove <= down
  const far = `not within ${reachPct}% on one close`

  const rows: { action: CallAction; text: string }[] = [
    {
      action: 'BUY',
      text: buyEverywhere ? `any close (even −${reachPct}%)` : buyAbove != null ? `close ≥ ${fmtLevel(buyAbove)}` : far,
    },
    {
      action: 'HOLD',
      text:
        sellEverywhere || buyEverywhere
          ? far
          : sellBelow != null && buyAbove != null
            ? `${fmtLevel(sellBelow)} – ${fmtLevel(buyAbove)}`
            : sellBelow != null
              ? `close > ${fmtLevel(sellBelow)}`
              : buyAbove != null
                ? `close < ${fmtLevel(buyAbove)}`
                : `any close within ±${reachPct}%`,
    },
    {
      action: 'SELL',
      text: sellEverywhere ? `any close (even +${reachPct}%)` : sellBelow != null ? `close ≤ ${fmtLevel(sellBelow)}` : far,
    },
  ]
  return (
    <div className="mt-1.5 rounded-md border border-white/[0.05] px-1.5 py-1" aria-label={`${call.label} price ladder for the next close`}>
      <div className="mb-0.5 flex justify-between text-[8px] text-ink-500">
        <span>Next close →</span>
        <span className="nums">now {fmtLevel(price)}</span>
      </div>
      {rows.map((r) => {
        const on = r.action === call.action
        return (
          <div
            key={r.action}
            className="nums flex items-baseline justify-between gap-1 rounded px-1 text-[9px] leading-[1.45]"
            style={on ? { background: TONE[r.action].soft } : undefined}
          >
            <span className="font-semibold" style={{ color: on ? TONE[r.action].color : 'var(--color-ink-400)' }}>
              {r.action}
              {on ? ' ◂ now' : ''}
            </span>
            <span className={on ? 'text-ink-100' : 'text-ink-400'}>{r.text}</span>
          </div>
        )
      })}
    </div>
  )
}

/** "Proven" only when the past record beats guessing with ~95% confidence. */
function EvidenceTag({ call }: { call: HorizonCall }) {
  const proven = call.evidence === 'proven'
  const tr = call.track
  const tip = proven
    ? `Proven: the same rule beat guessing by a statistically clear margin (z ${tr?.z.toFixed(1)} on ~${tr?.nEff} independent calls).`
    : call.evidence === 'untested'
      ? 'Untested: not enough history to check this rule yet. Treat it as a trend description only.'
      : `Unproven: the same rule has not clearly beaten guessing (z ${tr?.z.toFixed(1)} on ~${tr?.nEff} independent calls; needs 2.0). Treat it as a trend description, not a trade trigger.`
  return (
    <span
      className="rounded border px-1 py-0.5 text-[8px] font-semibold uppercase tracking-wide"
      style={
        proven
          ? { borderColor: 'var(--color-bull-500)', color: 'var(--color-bull-400)' }
          : { borderColor: 'color-mix(in oklab, var(--color-ink-500) 60%, transparent)', color: 'var(--color-ink-400)' }
      }
      title={tip}
      aria-label={tip}
    >
      {proven ? 'Proven' : call.evidence === 'untested' ? 'Untested' : 'Unproven'}
    </span>
  )
}

function fmtLevel(v: number) {
  const dp = v >= 10 ? 2 : 4
  return v.toLocaleString('en-US', { maximumFractionDigits: dp, minimumFractionDigits: dp })
}
