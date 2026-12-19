#!/usr/bin/env python3
"""Generate OTC daily-bar snapshot for the web app from TPEx dailyQuotes.

TPEx has no CORS headers, so the browser cannot fetch OTC history directly.
This build-time snapshot (per-stock JSON under data/otc-bars/) is the web
app's primary OTC bars source; FinMind remains the live gap-fill/fallback.
Re-run on each deploy to refresh:  python3 tools/gen-otc-bars.py
Raw responses are cached in /tmp/otc-raw/ so re-runs only fetch new dates.
"""
import json, os, re, subprocess, sys, time
from datetime import date, timedelta

WEB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(WEB, 'data', 'otc-bars')
RAW = '/tmp/otc-raw'
KEEP_DAYS = 260          # trading days kept in the snapshot
SCAN_DAYS = 420          # calendar days scanned back
URL = 'https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date={d}&type=EW'

os.makedirs(RAW, exist_ok=True)
os.makedirs(OUT, exist_ok=True)

def fetch_day(d):
    """Return parsed JSON for one date or None (holiday/error). Cached raw."""
    key = d.strftime('%Y%m%d')
    path = os.path.join(RAW, key + '.json')
    if os.path.exists(path):
        try:
            with open(path, encoding='utf-8') as f:
                return json.load(f)
        except Exception:
            pass
    url = URL.format(d=d.strftime('%Y/%m/%d'))
    body = None
    for attempt in range(3):
        try:
            r = subprocess.run(['curl', '-s', '--max-time', '60', '-H', 'User-Agent: Mozilla/5.0',
                                '-H', 'Origin: https://dasheng138125-lang.github.io', url],
                               capture_output=True, timeout=90)
            if r.returncode == 0 and len(r.stdout) > 1000:
                body = r.stdout
                break
        except Exception as e:
            print('fetch fail', key, e, flush=True)
        time.sleep(1 + attempt)
    if body is None:
        print('fetch fail (gave up)', key, flush=True)
        return None
    try:
        j = json.loads(body)
    except Exception:
        return None
    with open(path, 'wb') as f:
        f.write(body)
    time.sleep(0.15)
    return j

def num(s):
    if s is None: return None
    s = str(s).replace(',', '').strip()
    if s in ('', '---', '--', '-'): return None
    try: return float(s)
    except ValueError: return None

# --- collect trading days (fetch in parallel; raw cache makes re-runs cheap) ---
today = date(2026, 12, 20)
from concurrent.futures import ThreadPoolExecutor
scan = [today - timedelta(days=b) for b in range(SCAN_DAYS)]
scan = [d for d in scan if d.weekday() < 5]
with ThreadPoolExecutor(max_workers=6) as ex:
    fetched = list(ex.map(fetch_day, scan))
print('fetched', sum(1 for j in fetched if j), 'of', len(scan), 'weekdays', flush=True)

days = []          # list of (iso_date, {code: (o,h,l,c,v)})
for d, j in zip(scan, fetched):
    if not j: continue
    tables = j.get('tables') or []
    if not tables: continue
    rows = tables[0].get('data') or []
    if len(rows) < 100: continue   # holiday / empty
    fields = tables[0].get('fields') or []
    idx = {name: i for i, name in enumerate(fields)}
    need = ['代號', '開盤', '最高', '最低', '收盤', '成交股數']
    if any(n not in idx for n in need): continue
    bars = {}
    for r in rows:
        code = str(r[idx['代號']]).strip()
        if not code or code in bars: continue
        c = num(r[idx['收盤']]); v = num(r[idx['成交股數']])
        if c is None or not v: continue        # no trade that day -> no bar
        o = num(r[idx['開盤']]); h = num(r[idx['最高']]); l = num(r[idx['最低']])
        bars[code] = (o if o is not None else c, h if h is not None else c,
                      l if l is not None else c, c, int(v))
    if len(bars) < 100: continue
    days.append((d.isoformat(), bars))
    if len(days) >= KEEP_DAYS: break

days.reverse()
dates = [d for d, _ in days]
print('trading days:', len(dates), dates[0], '->', dates[-1], flush=True)

# --- code universe: sector_map OTC + 4-digit + 00xxx ETFs seen in TPEx data ---
want = set()
try:
    sm = json.load(open(os.path.join(WEB, 'data', 'sector_map.json'), encoding='utf-8'))
    for ind in sm.get('industries', []):
        for s in ind.get('stocks', []):
            if s.get('ex') == 'otc': want.add(str(s['code']).strip())
except Exception as e:
    print('sector_map read fail', e)
pat = re.compile(r'^(\d{4}|00\d{3}[A-Z]?)$')
seen = set()
for _, bars in days: seen.update(bars.keys())
want |= {c for c in seen if pat.match(c)}
print('universe codes:', len(want), flush=True)

# --- write per-stock files aligned to the shared date axis ---
n = len(dates)
written = []
for code in sorted(want):
    o = [None]*n; h = [None]*n; l = [None]*n; c = [None]*n; v = [None]*n
    cnt = 0
    for i, (_, bars) in enumerate(days):
        b = bars.get(code)
        if b:
            o[i], h[i], l[i], c[i], v[i] = b; cnt += 1
    if cnt < 25: continue   # too little history to score; FinMind fallback covers
    with open(os.path.join(OUT, code + '.json'), 'w', encoding='utf-8') as f:
        json.dump({'o': o, 'h': h, 'l': l, 'c': c, 'v': v}, f, separators=(',', ':'))
    written.append(code)

index = {'generatedAt': today.isoformat(), 'source': 'TPEx dailyQuotes (build-time snapshot)',
         'dates': dates, 'codes': written}
with open(os.path.join(OUT, 'index.json'), 'w', encoding='utf-8') as f:
    json.dump(index, f, separators=(',', ':'), ensure_ascii=False)
print('wrote', len(written), 'stock files + index.json; lastDate', dates[-1], flush=True)
