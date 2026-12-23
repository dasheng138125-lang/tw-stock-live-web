#!/usr/bin/env python3
"""Fetch latest 花枝丸 playlist video + auto captions (en-orig = YT
auto-translated transcript; zh-Hant often 429). Prints JSON metadata
and writes transcript to /tmp/hzw-transcript.txt for the cron agent
to summarize into data/huazhiwan.json. Usage: fetch-huazhiwan.py"""
import json, os, subprocess, sys, time
PL = "https://youtube.com/playlist?list=PL1iOQ_C5RF0dC-2rrc9jDjQmnX1MGpuej"
ENV = dict(os.environ, PYTHONPATH=os.path.expanduser("~/workspace/stock-app/tools-bin/pylibs"))
def ytdlp(*args):
    return subprocess.run([sys.executable, "-m", "yt_dlp", *args],
                          capture_output=True, text=True, env=ENV, timeout=300)
r = ytdlp("--flat-playlist", "--playlist-end", "3",
          "--print", "%(id)s\t%(title)s", PL)
lines = [l for l in r.stdout.strip().splitlines() if "\t" in l]
if not lines:
    print(json.dumps({"error": "playlist empty", "stderr": r.stderr[-500:]})); sys.exit(1)
vid, title = lines[0].split("\t", 1)
meta = ytdlp("--print", "%(upload_date)s\t%(title)s",
             f"https://www.youtube.com/watch?v={vid}")
up, full_title = (meta.stdout.strip().split("\t", 1) + [title])[:2]
os.makedirs("/tmp/hzw", exist_ok=True)
for f in os.listdir("/tmp/hzw"):
    os.remove("/tmp/hzw/" + f)
got = None
for lang in ("en-orig", "zh-Hant", "zh-Hans"):
    ytdlp("--write-auto-subs", "--sub-langs", lang, "--sub-format", "json3",
          "--skip-download", "-o", "/tmp/hzw/vid.%(ext)s",
          f"https://www.youtube.com/watch?v={vid}")
    p = f"/tmp/hzw/vid.{lang}.json3"
    if os.path.exists(p) and os.path.getsize(p) > 1000:
        got = p; break
    time.sleep(10)
if not got:
    print(json.dumps({"error": "no captions", "id": vid, "title": full_title})); sys.exit(2)
d = json.load(open(got))
rows = []
for e in d.get("events", []):
    s = "".join(x.get("utf8", "") for x in (e.get("segs") or [])).strip()
    if s:
        t = e.get("tStartMs", 0) // 1000
        rows.append(f"[{t//60:02d}:{t%60:02d}] {s}")
open("/tmp/hzw-transcript.txt", "w").write("\n".join(rows))
print(json.dumps({"id": vid, "title": full_title, "upload_date": up,
                  "url": f"https://www.youtube.com/watch?v={vid}",
                  "transcript": "/tmp/hzw-transcript.txt", "lines": len(rows)},
                 ensure_ascii=False))
