#!/usr/bin/env python3
"""Incremental OTC snapshot refresh (2026-12-23 optimization).

gen-otc-bars.py rebuilds 260 trading days from scratch (~420 TPEx
fetches of ~1.9MB each) and had a hardcoded date, so the snapshot went
stale. This script only fetches weekdays after the snapshot's last
date, appends them to the shared date axis, trims to 260 days and
rewrites per-stock files locally. Daily automation runs this; a full
gen-otc-bars.py rebuild is only needed for universe changes.
"""
import json, os, subprocess, sys, time
from datetime import date, timedelta

WEB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(WEB, 'data', 'otc-bars')
KEEP_DAYS = 260
URL = 'https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date={d}&type=EW'

def num(s):
    if s is None: return None
    s = str(s).replace(',', '').strip()
    if s in ('', '---', '--', '-'): return None
    try: return float(s)
    except ValueError: return None

def fetch_day(d):
    url = URL.format(d=d.strftime('%Y/%m/%d'))
    for attempt in range(3):
        try:
            r = subprocess.run(['curl', '-s', '--max-time', '60', '-H', 'User-Agent: Mozilla/5.0',
                                '-H', 'Origin: https://dasheng138125-lang.github.io', url],
                               capture_output=True, timeout=90)
            if r.returncode == 0 and len(r.stdout) > 1000:
                return json.loads(r.stdout)
        except Exception as e:
            print('fetch fail', d, e, flush=True)
        time.sleep(1 + attempt)
    return None

def parse_day(j):
    if not j: return None
    tables = j.get('tables') or []
    if not tables: return None
    rows = tables[0].get('data') or []
    if len(rows) < 100: return None
    fields = tables[0].get('fields') or []
    idx = {name: i for i, name in enumerate(fields)}
    need = ['代號', '開盤', '最高', '最低', '收盤', '成交股數']
    if any(n not in idx for n in need): return None
    bars = {}
    for r in rows:
        code = str(r[idx['代號']]).strip()
        if not code or code in bars: continue
        c = num(r[idx['收盤']]); v = num(r[idx['成交股數']])
        if c is None or not v: continue
        o = num(r[idx['開盤']]); h = num(r[idx['最高']]); l = num(r[idx['最低']])
        bars[code] = (o if o is not None else c, h if h is not None else c,
                      l if l is not None else c, c, int(v))
    return bars if len(bars) >= 100 else None

def main():
    index = json.load(open(os.path.join(OUT, 'index.json'), encoding='utf-8'))
    dates = index['dates']; codes = index['codes']
    last = date.fromisoformat(dates[-1])
    today = date.today()
    print('snapshot last', dates[-1], 'today', today, flush=True)
    new_days = []
    d = last + timedelta(days=1)
    while d <= today:
        if d.weekday() < 5:
            bars = parse_day(fetch_day(d))
            if bars:
                new_days.append((d.isoformat(), bars))
                print('fetched', d, len(bars), 'codes', flush=True)
            else:
                print('no data (holiday?)', d, flush=True)
        d += timedelta(days=1)
    if not new_days:
        print('already fresh, nothing to append', flush=True)
        return 0
    all_dates = dates + [x[0] for x in new_days]
    trim = max(0, len(all_dates) - KEEP_DAYS)
    final_dates = all_dates[trim:]
    for code in codes:
        path = os.path.join(OUT, code + '.json')
        try:
            cur = json.load(open(path, encoding='utf-8'))
        except Exception:
            continue
        for iso, bars in new_days:
            b = bars.get(code)
            for i, k in enumerate('ohlcv'):
                cur[k].append(b[i] if b else None)
        for k in 'ohlcv':
            cur[k] = cur[k][trim:]
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(cur, f, separators=(',', ':'))
    index['dates'] = final_dates
    index['generatedAt'] = today.isoformat()
    with open(os.path.join(OUT, 'index.json'), 'w', encoding='utf-8') as f:
        json.dump(index, f, separators=(',', ':'), ensure_ascii=False)
    print('appended', len(new_days), 'days; axis', final_dates[0], '->', final_dates[-1],
          '; codes', len(codes), flush=True)
    return 0

if __name__ == '__main__':
    sys.exit(main())
