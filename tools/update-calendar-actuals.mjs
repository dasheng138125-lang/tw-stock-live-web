// Fill data/calendar-actuals.json from FRED (official BEA/BLS/Census/DOL
// series, no API key via fredgraph.csv) for embedded calendar events
// released in the last 7 days. Run by .github/workflows/calendar-actuals.yml
// every 30 min during US release hours, so actuals land ~30 min after
// publication instead of waiting for a manual edit.
// Idempotent: existing entries are never overwritten (news-verified
// values win); only missing actuals are computed, and only when the
// latest FRED observation matches the expected reference period.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const OUT = 'data/calendar-actuals.json';
const nowSec = Math.floor(Date.now() / 1000);
const etEpoch = (y, mo, d, h, mi) =>
  Date.UTC(y, mo - 1, d, h + (mo > 3 && mo < 11 ? 4 : 5), mi) / 1000;

// Parse embedded events from js/data.js (single source of schedule).
const src = readFileSync('js/data.js', 'utf8');
const events = [];
const re = /ev\((\d+),\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+),\s*'[^']*',\s*'([^']+)'/g;
for (const m of src.matchAll(re)) {
  events.push({ epochSec: etEpoch(+m[1], +m[2], +m[3], +m[4], +m[5]), ffTitle: m[6] });
}
// NFP first-Friday convention mirrors embeddedEvents().
{
  const d = new Date();
  for (let k = -1; k < 2; k++) {
    const y = d.getUTCFullYear(), mo = d.getUTCMonth() + 1 + k;
    const yy = y + Math.floor((mo - 1) / 12), mm = ((mo - 1) % 12) + 1;
    let day = 1;
    while (new Date(Date.UTC(yy, mm - 1, day)).getUTCDay() !== 5) day++;
    events.push({ epochSec: etEpoch(yy, mm, day, 8, 30), ffTitle: 'Non-Farm Employment Change' });
  }
}

const cache = {};
async function fred(id) {
  if (cache[id]) return cache[id];
  const cosd = new Date(Date.now() - 400 * 86400e3).toISOString().slice(0, 10);
  let r = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      r = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${cosd}`,
        { signal: AbortSignal.timeout(30000) });
      if (r.ok) break;
    } catch (e) { r = null; }
    await new Promise(res => setTimeout(res, 3000 * (attempt + 1)));
  }
  if (!r || !r.ok) throw new Error(id + ' fetch failed');
  const rows = (await r.text()).trim().split('\n').slice(1)
    .map(l => l.split(',')).filter(p => p[1] && p[1] !== '.')
    .map(p => ({ date: p[0], ym: p[0].slice(0, 7), v: parseFloat(p[1]) }))
    .filter(r2 => Number.isFinite(r2.v));
  cache[id] = rows;
  return rows;
}
const pct = (a, b) => (a / b - 1) * 100;
const f1 = v => (Math.round(v * 10) / 10).toFixed(1);
const signed = v => (v >= 0 ? '+' : '') + f1(v) + '%';
// Expected reference month = month before release (monthly reports).
function expYm(epochSec) {
  const d = new Date(epochSec * 1000);
  const e = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  return e.getUTCFullYear() + '-' + String(e.getUTCMonth() + 1).padStart(2, '0');
}
async function monthly(id, epochSec) {
  const rows = await fred(id);
  const last = rows[rows.length - 1];
  if (!last || last.ym !== expYm(epochSec) || rows.length < 13) return null;
  return { rows, last, prev: rows[rows.length - 2], yearAgo: rows[rows.length - 13] };
}

const COMPUTE = {
  'Core PCE Price Index m/m': async e => {
    const m = await monthly('PCEPILFE', e.epochSec); if (!m) return null;
    return { actual: `年增 ${f1(pct(m.last.v, m.yearAgo.v))}%・月增 ${signed(pct(m.last.v, m.prev.v))}`, source: 'BEA/FRED' };
  },
  'PCE Price Index m/m': async e => {
    const m = await monthly('PCEPI', e.epochSec); if (!m) return null;
    return { actual: `年增 ${f1(pct(m.last.v, m.yearAgo.v))}%・月增 ${signed(pct(m.last.v, m.prev.v))}`, source: 'BEA/FRED' };
  },
  'Personal Spending m/m': async e => {
    const s = await monthly('PCE', e.epochSec); if (!s) return null;
    const i = await monthly('PI', e.epochSec);
    return { actual: `支出 ${signed(pct(s.last.v, s.prev.v))}` + (i ? `・所得 ${signed(pct(i.last.v, i.prev.v))}` : ''), source: 'BEA/FRED' };
  },
  'Durable Goods Orders m/m': async e => {
    const m = await monthly('DGORDER', e.epochSec); if (!m) return null;
    return { actual: signed(pct(m.last.v, m.prev.v)), source: 'Census/FRED' };
  },
  'New Home Sales': async e => {
    const m = await monthly('HSN1F', e.epochSec); if (!m) return null;
    return { actual: Math.round(m.last.v) + 'K', source: 'Census/FRED' };
  },
  'CPI m/m': async e => {
    const m = await monthly('CPIAUCSL', e.epochSec); if (!m) return null;
    return { actual: `年增 ${f1(pct(m.last.v, m.yearAgo.v))}%・月增 ${signed(pct(m.last.v, m.prev.v))}`, source: 'BLS/FRED' };
  },
  'PPI m/m': async e => {
    const m = await monthly('PPIFIS', e.epochSec); if (!m) return null;
    return { actual: `月增 ${signed(pct(m.last.v, m.prev.v))}`, source: 'BLS/FRED' };
  },
  'Non-Farm Employment Change': async e => {
    const m = await monthly('PAYEMS', e.epochSec); if (!m) return null;
    const chg = Math.round(m.last.v - m.prev.v);
    return { actual: (chg >= 0 ? '+' : '') + chg + 'K', source: 'BLS/FRED' };
  },
  'Unemployment Claims': async e => {
    const rows = await fred('ICSA');
    const last = rows[rows.length - 1];
    // Weekly: observation (week-ending Sat) must be within 10 days
    // before the release, else FRED has not ingested it yet.
    if (!last || Date.parse(last.date) / 1000 < e.epochSec - 10 * 86400) return null;
    return { actual: Math.round(last.v / 1000) + 'K', source: 'DOL/FRED' };
  },
  'Federal Funds Rate': async e => {
    const rows = await fred('DFEDTARU');
    const last = rows[rows.length - 1];
    if (!last || Date.parse(last.date) / 1000 < e.epochSec - 3 * 86400) return null;
    return { actual: f1(last.v) + '%（上限）', source: 'Fed/FRED' };
  },
};
const GDP_TITLES = ['Advance GDP q/q', 'Prelim GDP q/q', 'Final GDP q/q', 'GDP q/q'];
for (const t of GDP_TITLES) {
  COMPUTE[t] = async e => {
    const rows = await fred('A191RL1Q225SBEA');
    const last = rows[rows.length - 1];
    if (!last) return null;
    // Observation = quarter start; must be the quarter before release
    // quarter (advance) or same data quarter for prelim/final — accept
    // if obs quarter start is within 5 months before release.
    const age = e.epochSec - Date.parse(last.date) / 1000;
    if (age < 0 || age > 160 * 86400) return null;
    return { actual: signed(last.v), source: 'BEA/FRED' };
  };
}

const doc = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { actuals: {} };
doc.actuals = doc.actuals || {};
let added = 0;
for (const e of events) {
  if (e.epochSec > nowSec || e.epochSec < nowSec - 7 * 86400) continue;
  const key = e.epochSec + '|' + e.ffTitle;
  if (doc.actuals[key] || !COMPUTE[e.ffTitle]) continue;
  try {
    const hit = await COMPUTE[e.ffTitle](e);
    if (hit) { doc.actuals[key] = { ...hit, at: nowSec }; added++; console.log('filled', key, hit.actual); }
    else console.log('not ready', key);
  } catch (err) { console.log('error', key, String(err)); }
}
// Prune entries older than 60 days.
for (const k of Object.keys(doc.actuals)) {
  if (+k.split('|')[0] < nowSec - 60 * 86400) delete doc.actuals[k];
}
if (added) {
  doc.updatedAt = nowSec;
  writeFileSync(OUT, JSON.stringify(doc, null, 1) + '\n');
}
console.log('added', added, 'total', Object.keys(doc.actuals).length);
