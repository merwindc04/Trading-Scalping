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
const USD_AED = 3.6725
const GRAMS_PER_OZ = 31.1035
const KARATS = ['24K', '22K', '21K', '18K', '14K']
const MAX_HISTORY = 40
const HEARTBEAT_MS = 6 * 3600 * 1000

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

const main = async () => {
  const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null
  const html = await (await get(DJG_URL)).text()
  const board = parseBoard(html)
  const spotJson = await (await get(SPOT_URL)).json()
  const spot = Number(spotJson?.price)
  if (!(spot > 100)) throw new Error('bad spot price')

  const now = new Date().toISOString()
  const spotAedPerGram = (spot * USD_AED) / GRAMS_PER_OZ
  // Sanity: the board must sit near spot (shops never quote 10% away from it).
  const ratio = board['24K'] / spotAedPerGram
  if (ratio < 0.95 || ratio > 1.08) throw new Error(`board/spot ratio ${ratio.toFixed(4)} is implausible`)

  const history = prev?.history ?? []
  const last = history[history.length - 1]
  const changed = !last || KARATS.some((k) => (last.board[k] ?? null) !== (board[k] ?? null))
  if (changed) {
    history.push({ seenAt: now, board, spotUsd: Math.round(spot * 100) / 100, premium: Math.round(ratio * 1e6) / 1e6 })
    while (history.length > MAX_HISTORY) history.shift()
  }

  const stale = !prev || Date.now() - Date.parse(prev.checkedAt) > HEARTBEAT_MS
  if (!changed && !stale) {
    console.log(`unchanged · 24K ${board['24K']} · spot ${spot}`)
    console.log('CHANGED=0')
    return
  }
  const out = {
    source: 'Dubai Jewellery Group suggested retail rate (dubaicityofgold.com)',
    unit: 'AED per gram',
    checkedAt: now,
    board,
    boardSeenAt: changed ? now : prev.boardSeenAt,
    history,
  }
  writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n')
  console.log(`${changed ? 'board changed' : 'heartbeat'} · 24K ${board['24K']} · spot ${spot} · premium ${ratio.toFixed(4)}`)
  console.log('CHANGED=1')
}

main().catch((e) => {
  console.error(`rate recorder failed: ${e.message}`)
  console.log('CHANGED=0')
  process.exitCode = 1
})
