#!/usr/bin/env python3
"""Generate data/otc-screen.json from the embedded OTC bars snapshot.

The web 當沖候選 nightly screen needs the OTC day table (close, gain%,
volume, turnover) for the snapshot's last date. TPEx sends no CORS
headers and FinMind's bulk endpoint is sponsor-gated, so the browser
cannot build that table live on weekends/pre-open. This script derives
it at build time from data/otc-bars/ (regenerate after gen-otc-bars.py).

Output: {date, generatedAt, rows: [{code, close, gainPct, volumeLots,
tradeValue}]} for every snapshot code with a bar on the last date.
tradeValue is approximated as close * volumeShares (ranking only).
"""
import json
import os

ROOT = os.path.join(os.path.dirname(__file__), '..')
BARS_DIR = os.path.join(ROOT, 'data', 'otc-bars')
OUT = os.path.join(ROOT, 'data', 'otc-screen.json')


def main():
    with open(os.path.join(BARS_DIR, 'index.json'), encoding='utf-8') as f:
        ix = json.load(f)
    dates = ix['dates']
    last_date = dates[-1]
    rows = []
    for code in ix['codes']:
        path = os.path.join(BARS_DIR, f'{code}.json')
        if not os.path.exists(path):
            continue
        with open(path, encoding='utf-8') as f:
            j = json.load(f)
        closes = j.get('c') or []
        vols = j.get('v') or []
        # find last two non-null closes aligned to the shared date axis
        last_i = None
        for i in range(len(dates) - 1, -1, -1):
            if i < len(closes) and closes[i] is not None:
                last_i = i
                break
        if last_i is None or dates[last_i] != last_date:
            continue
        prev_close = None
        for i in range(last_i - 1, -1, -1):
            if i < len(closes) and closes[i] is not None:
                prev_close = closes[i]
                break
        close = closes[last_i]
        vol_shares = vols[last_i] if last_i < len(vols) and vols[last_i] else 0
        gain = (close / prev_close - 1) * 100 if prev_close else None
        rows.append({
            'code': code,
            'close': close,
            'gainPct': round(gain, 4) if gain is not None else None,
            'volumeLots': int(vol_shares // 1000),
            'tradeValue': int(close * vol_shares),
        })
    out = {'date': last_date, 'generatedAt': ix.get('generatedAt', ''), 'rows': rows}
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print(f'otc-screen: {len(rows)} rows for {last_date} -> {OUT}')


if __name__ == '__main__':
    main()
