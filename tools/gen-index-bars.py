#!/usr/bin/env python3
"""Generate TAIEX daily-bar snapshot for the web app (cold-start fallback).

The homepage market chart + market score must paint instantly even on a
first-ever visit or when TWSE fetches stall (iOS Safari). This build-time
snapshot (data/index-bars.json, ~260 trading days) is merged under live
TWSE data by js/data.js fetchIndexBars(); live fetches gap-fill newer days.
Re-run on each deploy to refresh:  python3 tools/gen-index-bars.py
"""
import json, os, subprocess, sys, time
from datetime import date

WEB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(WEB, 'data', 'index-bars.json')
KEEP_DAYS = 1300
MONTHS = 62

def fetch_json(url):
    for attempt in range(3):
        try:
            r = subprocess.run(['curl', '-s', '--max-time', '45', '-H', 'User-Agent: Mozilla/5.0',
                                '-H', 'Origin: https://dasheng138125-lang.github.io', url],
                               capture_output=True, timeout=60)
            if r.returncode == 0 and len(r.stdout) > 100:
                return json.loads(r.stdout)
        except Exception as e:
            print('fetch fail', url, e, flush=True)
        time.sleep(1 + attempt)
    return None

def num(s):
    if s is None: return None
    s = str(s).replace(',', '').strip()
    if s in ('', '---', '--', '-'): return None
    try: return float(s)
    except ValueError: return None

def roc_to_iso(s):
    p = str(s).strip().split('/')
    if len(p) != 3: return None
    try:
        y = int(p[0]) + 1911; m = int(p[1]); d = int(p[2])
    except ValueError:
        return None
    return f'{y:04d}-{m:02d}-{d:02d}'

today = date.today()
bars = {}   # iso -> [o,h,l,c,v]
# Merge existing snapshot first: TWSE MI_5MINS_HIST returned 0 bars for
# 2026-11/12 (2026-12-28), which made the guard restore the stale file.
# Fetched bars overwrite; snapshot-only recent days survive.
try:
    prev = json.load(open(OUT, encoding='utf-8'))
    for i, d in enumerate(prev['dates']):
        bars[d] = [prev['o'][i], prev['h'][i], prev['l'][i], prev['c'][i], prev['v'][i]]
    print('merged existing snapshot', len(bars), 'days ->', prev['dates'][-1], flush=True)
except Exception as e:
    print('no existing snapshot to merge:', e, flush=True)
for back in range(MONTHS):
    y = today.year + (today.month - 1 - back) // 12
    m = (today.month - 1 - back) % 12 + 1
    ymd = f'{y:04d}{m:02d}01'
    hist = fetch_json(f'https://www.twse.com.tw/indicesReport/MI_5MINS_HIST?response=json&date={ymd}')
    fmt = fetch_json(f'https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?response=json&date={ymd}')
    vols = {}
    if fmt and str(fmt.get('stat', '')).upper() == 'OK':
        fields = fmt.get('fields') or []
        i_date = next((i for i, f in enumerate(fields) if '日期' in f), -1)
        i_vol = next((i for i, f in enumerate(fields) if '成交股數' in f), -1)
        if i_date >= 0 and i_vol >= 0:
            for r in fmt.get('data') or []:
                d = roc_to_iso(r[i_date]); v = num(r[i_vol])
                if d and v is not None: vols[d] = int(v)
    got = 0
    if hist and str(hist.get('stat', '')).upper() == 'OK':
        fields = hist.get('fields') or []
        idx = {name: i for i, name in enumerate(fields)}
        def col(key):
            return next((i for n, i in idx.items() if key in n), -1)
        i_date, i_o, i_h, i_l, i_c = col('日期'), col('開盤'), col('最高'), col('最低'), col('收盤')
        if i_date >= 0 and i_c >= 0:
            for r in hist.get('data') or []:
                d = roc_to_iso(r[i_date]); c = num(r[i_c])
                if not d or c is None: continue
                o = num(r[i_o]) if i_o >= 0 else None
                h = num(r[i_h]) if i_h >= 0 else None
                l = num(r[i_l]) if i_l >= 0 else None
                bars[d] = [o if o is not None else c, h if h is not None else c,
                           l if l is not None else c, c, vols.get(d, 0)]
                got += 1
    print(ymd, 'bars', got, flush=True)
    time.sleep(0.2)

# OpenAPI FMTQIK fallback (current month close+volume) for months where
# MI_5MINS_HIST returns nothing; OHL falls back to close for new days.
oa = fetch_json('https://openapi.twse.com.tw/v1/exchangeReport/FMTQIK')
if isinstance(oa, list):
    added = 0
    for r in oa:
        ds = str(r.get('Date', ''))
        if len(ds) != 7: continue
        d = f'{int(ds[:3]) + 1911:04d}-{ds[3:5]}-{ds[5:7]}'
        c = num(r.get('TAIEX')); v = num(r.get('TradeVolume'))
        if c is None: continue
        if d in bars:
            if v is not None: bars[d][4] = int(v)
        else:
            bars[d] = [c, c, c, c, int(v) if v is not None else 0]; added += 1
    print('openapi FMTQIK rows', len(oa), 'added', added, flush=True)

dates = sorted(bars.keys())[-KEEP_DAYS:]
if len(dates) < 60:
    print('too few bars:', len(dates)); sys.exit(1)
out = {'generatedAt': today.isoformat(), 'source': 'TWSE MI_5MINS_HIST + FMTQIK (build-time snapshot)',
       'dates': dates,
       'o': [bars[d][0] for d in dates], 'h': [bars[d][1] for d in dates],
       'l': [bars[d][2] for d in dates], 'c': [bars[d][3] for d in dates],
       'v': [bars[d][4] for d in dates]}
with open(OUT, 'w', encoding='utf-8') as f:
    json.dump(out, f, separators=(',', ':'), ensure_ascii=False)
print('wrote', OUT, len(dates), 'days', dates[0], '->', dates[-1], 'last close', bars[dates[-1]][3], flush=True)
