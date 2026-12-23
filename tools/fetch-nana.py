#!/usr/bin/env python3
"""Fetch latest NaNa說美股 playlist video + auto captions.
Original ASR track is zh-Hant (vtt only); translated tracks often 429.
Prints JSON metadata, writes transcript to /tmp/nana-transcript.txt for
the cron agent to summarize into data/nana.json. If the latest videoId
equals data/nana.json's, cron skips (no new video). Usage: fetch-nana.py"""
import json, os, re, subprocess, sys, time
PL = "https://youtube.com/playlist?list=PL1v-9N4pfS-8JmbV47M1sQL1OkDPYlEsK"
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
os.makedirs("/tmp/nana", exist_ok=True)
for f in os.listdir("/tmp/nana"):
    os.remove("/tmp/nana/" + f)
rows = None
for lang, fmt in (("zh-Hant", "vtt"), ("zh-Hans", "vtt"), ("en-yue", "json3")):
    ytdlp("--write-auto-subs", "--sub-langs", lang, "--sub-format", fmt,
          "--skip-download", "-o", "/tmp/nana/vid.%(ext)s",
          f"https://www.youtube.com/watch?v={vid}")
    p = f"/tmp/nana/vid.{lang}.{fmt}"
    if os.path.exists(p) and os.path.getsize(p) > 1000:
        if fmt == "vtt":
            rows = []
            for l in open(p).read().splitlines():
                l = re.sub(r"<[^>]+>", "", l).strip()
                if l and "-->" not in l and not l.startswith(("WEBVTT", "Kind:", "Language:")) and not l.isdigit():
                    if not rows or rows[-1] != l:
                        rows.append(l)
        else:
            d = json.load(open(p))
            rows = []
            for e in d.get("events", []):
                s = "".join(x.get("utf8", "") for x in (e.get("segs") or [])).strip()
                if s:
                    rows.append(s)
        if rows and len(rows) > 20:
            break
        rows = None
    time.sleep(15)  # captions endpoint 429s easily; back off
if not rows:
    print(json.dumps({"error": "no captions", "id": vid, "title": full_title})); sys.exit(2)
open("/tmp/nana-transcript.txt", "w").write("\n".join(rows))
print(json.dumps({"id": vid, "title": full_title, "upload_date": up,
                  "url": f"https://www.youtube.com/watch?v={vid}",
                  "transcript": "/tmp/nana-transcript.txt", "lines": len(rows)},
                 ensure_ascii=False))
