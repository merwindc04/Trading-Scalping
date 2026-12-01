#!/usr/bin/env node
/* ============================================================
   UAE gold board-rate recorder (run by .github/workflows/uae-gold-rates.yml)

   Reads the official "suggested retail" board rate published by the
   Dubai Jewellery Group (dubaicityofgold.com) — the per-gram price
   shops display across the UAE, Abu Dhabi included — together with
   the live XAU spot price at the same moment.

   Writes a small JSON file the app loads (the browser cannot read
   the DJG page directly: no CORS). A board change is appended to
   `history` with the spot seen when the change was detected, so the
   app can measure the board's margin over spot.

   Usage: node scripts/fetch-uae-rates.mjs <path/to/uae-gold.json>
   Exit code 0 always; prints CHANGED=1 when the file content changed.
   ============================================================ */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'

const OUT = process.argv[2] ?? 'uae-gold.json'
const DJG_URL = 'https://dubaicityofgold.com/'
const SPOT_URL = 'https://api.gold-api.com/price/XAU'
const SQ_URL = 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD'
const PAXG_URL = 'https://data-api.binance.vision/api/v3/ticker/bookTicker?symbol=PAXGUSDT'
const USD_AED = 3.6725
const GRAMS_PER_OZ = 31.1035
const KARATS = ['24K', '22K', '21K', '18K', '14K']
const MAX_HISTORY = 40
// Re-record spot when the PAXG gap moves more than this, or at least this often.
const BASIS_TOLERANCE = 0.0003
const SPOT_REFRESH_MS = 60 * 60 * 1000

async function get(url, init) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 20000)
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (AurumPulse rate recorder)', ...(init?.headers ?? {}) } })
    if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`)
    return r
  } finally {
    clearTimeout(t)
  }
}

function parseBoard(html) {
  const board = {}
  const re = /sortd-gold-type">\s*(\d{2})K Gold\s*<\/span>\s*<span class="sortd-gold-value">\s*AED\s*([\d,.]+)/gi
  let m
  while ((m = re.exec(html))) board[`${m[1]}K`] = Number(m[2].replace(/,/g, ''))
  for (const k of ['24K', '22K', '21K', '18K']) {
    if (!(board[k] > 50 && board[k] < 5000)) throw new Error(`could not read ${k} from the DJG page`)
  }
  // Sanity: lower karats must be cheaper.
  if (!(board['24K'] > board['22K'] && board['22K'] > board['21K'] && board['21K'] > board['18K'])) throw new Error('karat order looks wrong')
  return board
}

/** True XAU/USD spot: mid of Swissquote's live broker quote (falls back to gold-api.com). */
async function trueSpot() {
  try {
    const rows = await (await get(SQ_URL)).json()
    const mids = rows.flatMap((r) => r.spreadProfilePrices ?? []).map((p) => (Number(p.bid) + Number(p.ask)) / 2).filter((v) => v > 100)
    if (mids.length) return { price: mids.sort((a, b) => a - b)[Math.floor(mids.length / 2)], source: 'Swissquote XAU/USD' }
  } catch (e) {
    console.error(`swissquote failed: ${e.message}`)
  }
  const j = await (await get(SPOT_URL)).json()
  return { price: Number(j?.price), source: 'gold-api.com XAU' }
}

async function paxgMid() {
  const j = await (await get(PAXG_URL)).json()
  return (Number(j.bidPrice) + Number(j.askPrice)) / 2
}

const main = async () => {
  const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null
  const now = new Date().toISOString()

  // 1 · Live spot and the PAXG→spot gap (the app's candles come from PAXG).
  const [sp, paxg] = await Promise.all([trueSpot(), paxgMid()])
  const spot = sp.price
  if (!(spot > 100) || !(paxg > 100)) throw new Error('bad spot / PAXG price')
  const basis = spot / paxg
  if (basis < 0.97 || basis > 1.03) throw new Error(`PAXG basis ${basis.toFixed(5)} is implausible`)
  const spotRec = { at: now, xauUsd: Math.round(spot * 100) / 100, paxgUsd: Math.round(paxg * 100) / 100, basis: Math.round(basis * 1e6) / 1e6, source: sp.source }

  // 2 · The DJG shop board (kept as reference; failure here must not block the spot record).
  let board = prev?.board ?? null
  let boardChanged = false
  const history = prev?.history ?? []
  try {
    board = parseBoard(await (await get(DJG_URL)).text())
    const ratio = board['24K'] / ((spot * USD_AED) / GRAMS_PER_OZ)
    if (ratio < 0.95 || ratio > 1.08) throw new Error(`board/spot ratio ${ratio.toFixed(4)} is implausible`)
    const last = history[history.length - 1]
    boardChanged = !last || KARATS.some((k) => (last.board[k] ?? null) !== (board[k] ?? null))
    if (boardChanged) {
      history.push({ seenAt: now, board, spotUsd: spotRec.xauUsd, premium: Math.round(ratio * 1e6) / 1e6 })
      while (history.length > MAX_HISTORY) history.shift()
    }
  } catch (e) {
    console.error(`DJG board failed: ${e.message}`)
    board = prev?.board ?? null
  }

  // Commit when the board changes, the PAXG gap moves, or the spot record is getting old.
  const ps = prev?.spot
  const basisMoved = !ps || Math.abs(ps.basis - spotRec.basis) / ps.basis > BASIS_TOLERANCE
  const spotOld = !ps || Date.now() - Date.parse(ps.at) > SPOT_REFRESH_MS
  if (!boardChanged && !basisMoved && !spotOld) {
    console.log(`unchanged · spot ${spot.toFixed(2)} · basis ${basis.toFixed(5)} · 24K board ${board?.['24K']}`)
    console.log('CHANGED=0')
    return
  }
  const out = {
    source: 'Live XAU spot (Swissquote) + Dubai Jewellery Group suggested retail board (dubaicityofgold.com)',
    unit: 'AED per gram',
    checkedAt: now,
    spot: spotRec,
    board,
    boardSeenAt: boardChanged ? now : prev?.boardSeenAt ?? now,
    history,
  }
  writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n')
  console.log(`${boardChanged ? 'board changed' : basisMoved ? 'basis moved' : 'refresh'} · spot ${spot.toFixed(2)} (${sp.source}) · PAXG ${paxg.toFixed(2)} · basis ${basis.toFixed(5)}`)
  console.log('CHANGED=1')
}

main().catch((e) => {
  console.error(`rate recorder failed: ${e.message}`)
  console.log('CHANGED=0')
  process.exitCode = 1
})
