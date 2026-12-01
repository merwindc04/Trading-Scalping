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
        Hit rate = how often the same rule moved the called way before, vs. the rate you'd get by always guessing the more common direction. Probabilities, not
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
      </div>
      <div className="mt-1 flex flex-wrap gap-x-1.5 text-[9px] font-semibold">
        {call.frames.map((f) => (
          <span key={f.timeframe} className="nums" style={{ color: frameTone(f.direction) }}>
            {f.timeframe} {f.direction === 'BULLISH' ? '▲' : f.direction === 'BEARISH' ? '▼' : '•'}
          </span>
        ))}
        <span className="nums font-normal text-ink-500">· {call.score}/100</span>
      </div>
      <div className="nums mt-1 text-[9px] leading-snug text-ink-400">
        {level != null ? (
          <>Cancel on close {call.action === 'BUY' ? 'below' : 'above'} <span className="text-ink-200">{fmtLevel(level)}</span></>
        ) : call.breakUp != null && call.breakDown != null ? (
          <>
            BUY above <span className="text-ink-200">{fmtLevel(call.breakUp)}</span> · SELL below <span className="text-ink-200">{fmtLevel(call.breakDown)}</span>
          </>
        ) : (
          'Waiting for data'
        )}
      </div>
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

function fmtLevel(v: number) {
  const dp = v >= 10 ? 2 : 4
  return v.toLocaleString('en-US', { maximumFractionDigits: dp, minimumFractionDigits: dp })
}
