// 問達達 Q&A trial (user 2026-12-31 「免登入問答試看看」).
// No-login, no account embedding, no external LLM call: answers are
// computed locally from the site's own live_feed.json (Top 150 pool,
// signals, insti2d, penguin ledger). Zero API cost, nothing to abuse
// server-side; client-side soft limits (length/cooldown/daily count)
// only keep the UI sane. This is NOT Muse itself — the UI says so.
// A real LLM backend would need a Worker + API key + per-device caps
// (see ~/workspace/stock-app/qa-cost-eval-20261231.md).
(function (global) {
  'use strict';
  var MAX_LEN = 80, DAILY_CAP = 60, COOLDOWN_MS = 800;

  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toFixed(d == null ? 2 : d); }
  function pct(n) { return n == null || !isFinite(n) ? '—' : (n >= 0 ? '+' : '') + Number(n).toFixed(2) + '%'; }
  function isEtf(code) { return /^00/.test(String(code)); }

  function projVolRatio(e, feed, helpers) {
    if (!e || !(e.todayVolumeLots > 0) || !(e.prevDayVolumeLots > 0)) return null;
    var lots = e.todayVolumeLots;
    var hm = /^(\d{1,2}):(\d{2})$/.exec((feed && feed.generatedAtHm) || '');
    if (hm && helpers && helpers.paceFractionAtMinute) {
      var min = Number(hm[1]) * 60 + Number(hm[2]);
      if (min >= 540 && min <= 810) {
        var frac = helpers.paceFractionAtMinute(min);
        if (frac > 0 && frac < 1) lots = lots / frac;
      }
    }
    return lots / e.prevDayVolumeLots;
  }

  function gapOf(e, helpers) {
    if (helpers && helpers.gapPctOfBars && e.bars5) {
      var g = helpers.gapPctOfBars(e.bars5, helpers.nowSec ? helpers.nowSec() : Math.floor(Date.now() / 1000));
      if (g != null) return { gapPct: g, rising: helpers.gapSlopeRisingOfBars ? !!helpers.gapSlopeRisingOfBars(e.bars5, helpers.nowSec ? helpers.nowSec() : Math.floor(Date.now() / 1000)) : false };
    }
    if (e.earlyGap) return { gapPct: e.earlyGap.gapPct, rising: !!e.earlyGap.rising };
    return null;
  }

  function entries(feed) {
    var out = [];
    var by = (feed && feed.signalsByCode) || {};
    Object.keys(by).forEach(function (c) { out.push(by[c]); });
    return out;
  }

  function strictBk(e, helpers) {
    return (e.signals || []).filter(function (x) {
      if (!x.attackBreakout || x.gapFlip || x.type === '開口翻多') return false;
      return helpers && helpers.isStrictBreakoutBuy ? helpers.isStrictBreakoutBuy(x) : false;
    });
  }

  function gapLongList(feed, helpers) {
    return entries(feed).filter(function (e) {
      if (isEtf(e.code) || e.industry === '金融保險') return false;
      var g = gapOf(e, helpers);
      if (!g || g.gapPct < 0.2 || !g.rising) return false;
      var vr = projVolRatio(e, feed, helpers);
      if (vr != null && vr < 0.7) return false;
      e._qaGap = g.gapPct; e._qaVr = vr;
      return true;
    }).sort(function (a, b) { return a._qaGap - b._qaGap; });
  }

  function applyFilters(list, q, feed, helpers) {
    var out = list;
    if (/主力/.test(q)) out = out.filter(function (e) { return ((feed.insti2dByCode || {})[e.code] || 0) > 0; });
    if (/量增/.test(q)) out = out.filter(function (e) { var vr = projVolRatio(e, feed, helpers); return vr != null && vr > 1; });
    return out;
  }

  function line(e, extra) {
    return '・' + e.name + ' ' + e.code + ' ' + fmt(e.price) + '（' + pct(e.changePctToday) + '）分數 ' + (e.score == null ? '—' : e.score) + (extra || '');
  }

  function head(feed) {
    return '（資料 ' + (feed.date || '—') + ' ' + (feed.generatedAtHm || '') + '・Top 150 池）\n';
  }
  var FOOT = '\n虛擬參考・非投資建議，買不買自己判斷。';

  function stockAnswer(e, feed, helpers) {
    var insti = (feed.insti2dByCode || {})[e.code];
    var rr = (feed.rrByCode || {})[e.code];
    var bk = strictBk(e, helpers);
    var last = (e.signals || []).slice().sort(function (a, b) { return (b.epochSec || 0) - (a.epochSec || 0); })[0];
    var s = head(feed) + e.name + ' ' + e.code + '（' + (e.industry || '—') + '）\n'
      + '價 ' + fmt(e.price) + '（' + pct(e.changePctToday) + '）・分數 ' + (e.score == null ? '—' : e.score) + '・' + (e.pattern || '') + '\n'
      + '十日線 ' + fmt(e.ma10Price) + '（距 ' + pct(e.ma10DistPct) + '）' + (e.ma10DistPct >= 0 ? '，站上十日線' : '，十日線下方') + '\n';
    if (e.gap2) s += '兩分開口 ' + pct(e.gap2.gapPct) + (e.gap2.rising ? '・兩線往上' : '') + '\n';
    if (bk.length) s += '今日有嚴格突破買（攻擊量＋真突破＋兩線往上）\n';
    else if (last) s += '最新訊號：' + last.type + '\n';
    if (insti != null) s += '近兩日三大法人合計' + (insti > 0 ? '買超 ' + insti + ' 張（主力買）' : insti < 0 ? '賣超 ' + Math.abs(insti) + ' 張' : '持平') + '\n';
    if (rr != null) s += '風報比約 ' + fmt(rr, 1) + ':1' + (rr >= 2 ? '（達 2:1）' : '（低，未達 2:1，不追高）') + '\n';
    return s + FOOT;
  }

  function answer(rawQ, feed, helpers) {
    var q = String(rawQ || '').trim().slice(0, MAX_LEN);
    if (!feed || !feed.signalsByCode) return '資料還沒載入好，等幾秒再問一次。';
    if (!q || /^(hi|hello|你好|嗨|help|幫助|你會什麼|可以問什麼)/i.test(q)) {
      return '我用本站即時資料回答，可以問：\n・今天開口多有哪些？\n・突破買有哪些？\n・主力買＋量增有哪些？\n・大盤怎麼看？／企鵝持股？\n・2330 怎麼看？（代號或股名，限 Top 150 池）' + FOOT;
    }
    if (/企鵝/.test(q)) {
      var p = feed.penguin || {}, hs = p.holdings || [];
      var s = head(feed) + '企鵝總資產約 NT$' + Math.round(p.assets || 0).toLocaleString('en-US')
        + '・累計 ' + pct(p.cumPct) + '・持股 ' + hs.length + ' 檔\n';
      hs.forEach(function (h) { s += '・' + h.name + ' ' + h.code + ' 成本 ' + fmt(h.avgCost) + ' 現價 ' + fmt(h.price) + '（' + pct(h.pnlPct) + '）\n'; });
      return s + FOOT;
    }
    if (/大盤|指數|市場|加權/.test(q)) {
      var m = feed.market || {}, t = m.taiex || {};
      return head(feed) + '加權 ' + fmt(t.price) + '（' + pct(t.changePct) + '）\n大盤分數 ' + (m.score == null ? '—' : m.score)
        + '・' + (m.label || '') + '・上漲家數比 ' + (m.breadthPct == null ? '—' : m.breadthPct + '%') + FOOT;
    }
    if (/突破買/.test(q)) {
      var bkList = entries(feed).filter(function (e) {
        if (isEtf(e.code) || e.industry === '金融保險') return false;
        if (!strictBk(e, helpers).length) return false;
        var vr = projVolRatio(e, feed, helpers);
        return vr == null || vr >= 0.9;
      });
      bkList = applyFilters(bkList, q, feed, helpers);
      if (!bkList.length) return head(feed) + '目前沒有符合的嚴格突破買（攻擊量＋真突破整理高＋兩線往上）。' + FOOT;
      return head(feed) + '嚴格突破買 ' + bkList.length + ' 檔：\n'
        + bkList.slice(0, 10).map(function (e) { return line(e); }).join('\n') + FOOT;
    }
    if (/開口多/.test(q)) {
      var gl = applyFilters(gapLongList(feed, helpers), q, feed, helpers);
      if (!gl.length) return head(feed) + '目前沒有符合的開口多（開口≥0.2%＋兩線往上＋量不縮）。' + FOOT;
      return head(feed) + '開口多 ' + gl.length + ' 檔（開口小到大，先卡位不追高）：\n'
        + gl.slice(0, 10).map(function (e) { return line(e, '・開口 ' + pct(e._qaGap)); }).join('\n') + FOOT;
    }
    if (/主力|量增/.test(q)) {
      var base = applyFilters(gapLongList(feed, helpers), q, feed, helpers);
      var label = '開口多裡';
      if (!base.length) { base = applyFilters(entries(feed), q, feed, helpers); label = 'Top 150 裡'; }
      base = base.slice().sort(function (a, b) {
        return (((feed.insti2dByCode || {})[b.code] || 0) - ((feed.insti2dByCode || {})[a.code] || 0));
      });
      if (!base.length) return head(feed) + '目前沒有符合的股票。' + FOOT;
      return head(feed) + label + '符合 ' + base.length + ' 檔：\n' + base.slice(0, 10).map(function (e) {
        var insti = (feed.insti2dByCode || {})[e.code];
        return line(e, insti != null ? '・近兩日法人 ' + (insti >= 0 ? '+' : '') + insti + ' 張' : '');
      }).join('\n') + FOOT;
    }
    if (/加重/.test(q)) {
      var al = (feed.alerts && feed.alerts.list) || [];
      if (!al.length) return head(feed) + '今日尚無加重提醒。' + FOOT;
      return head(feed) + '今日加重提醒 ' + al.length + ' 則：\n'
        + al.slice(-10).map(function (a) { return '・' + a.name + ' ' + a.code + ' ' + (a.timeHhMm || ''); }).join('\n') + FOOT;
    }
    if (/高分|分數.*(高|排行|前)|排行/.test(q)) {
      var top = entries(feed).slice().sort(function (a, b) { return (b.score || 0) - (a.score || 0); }).slice(0, 10);
      return head(feed) + '分數前 10：\n' + top.map(function (e) { return line(e); }).join('\n') + FOOT;
    }
    // Stock by code or name
    var codeM = q.toUpperCase().match(/[0-9]{4,6}[A-Z]?/);
    var by = feed.signalsByCode;
    if (codeM && by[codeM[0]]) return stockAnswer(by[codeM[0]], feed, helpers);
    var hit = entries(feed).filter(function (e) { return e.name && q.indexOf(e.name) >= 0; })
      .sort(function (a, b) { return b.name.length - a.name.length; })[0];
    if (hit) return stockAnswer(hit, feed, helpers);
    if (codeM) return '「' + codeM[0] + '」不在今日 Top 150 掃描池，問答查不到；到自選頁查詢可看該股。' + FOOT;
    return '這題我用本站資料答不了（試作版只答看盤資料）。試試：開口多、突破買、主力買＋量增、大盤、企鵝，或輸入代號／股名。' + FOOT;
  }

  // ---- UI (browser only) ----
  function initUi() {
    var box = document.getElementById('qa-box');
    if (!box) return;
    var input = document.getElementById('qa-input');
    var btn = document.getElementById('qa-send');
    var feedCache = null, feedAt = 0, lastSend = 0;
    function helpers() {
      var D = global.TwData || {}, IS = global.IntradaySignals || {}, LJ = global.LiveJudge || {};
      return {
        gapPctOfBars: D.gapPctOfBars, gapSlopeRisingOfBars: D.gapSlopeRisingOfBars, nowSec: D.nowSec,
        isStrictBreakoutBuy: IS.isStrictBreakoutBuy, paceFractionAtMinute: LJ.paceFractionAtMinute
      };
    }
    function addMsg(text, mine) {
      var div = document.createElement('div');
      div.className = 'qa-msg' + (mine ? ' qa-mine' : '');
      div.textContent = text; // textContent only: no HTML injection
      box.appendChild(div);
      while (box.children.length > 40) box.removeChild(box.firstChild);
      box.scrollTop = box.scrollHeight;
    }
    function dailyOk() {
      try {
        var k = 'qa_count_' + new Date().toISOString().slice(0, 10);
        var n = Number(localStorage.getItem(k) || 0);
        if (n >= DAILY_CAP) return false;
        localStorage.setItem(k, String(n + 1));
      } catch (e) {}
      return true;
    }
    function ask(q) {
      q = String(q || '').trim().slice(0, MAX_LEN);
      if (!q) return;
      var now = Date.now();
      if (now - lastSend < COOLDOWN_MS) return;
      lastSend = now;
      addMsg(q, true);
      if (!dailyOk()) { addMsg('今日問答次數已達試作上限（' + DAILY_CAP + ' 次），明天再來。'); return; }
      var use = function (feed) { addMsg(answer(q, feed, helpers())); };
      if (feedCache && now - feedAt < 60000) { use(feedCache); return; }
      fetch('data/live_feed.json?t=' + Math.floor(now / 60000), { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (f) { feedCache = f; feedAt = Date.now(); use(f); })
        .catch(function () { addMsg('資料載入失敗，等一下再問。'); });
    }
    btn.addEventListener('click', function () { ask(input.value); input.value = ''; });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { ask(input.value); input.value = ''; } });
    Array.prototype.forEach.call(document.querySelectorAll('.qa-chip'), function (c) {
      c.addEventListener('click', function () { ask(c.getAttribute('data-q')); });
    });
    addMsg('問我看盤資料：開口多、突破買、主力買＋量增、大盤、企鵝，或輸入代號／股名。');
  }

  var api = { answer: answer, MAX_LEN: MAX_LEN, DAILY_CAP: DAILY_CAP };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.DadaQA = api;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUi);
    else initUi();
  }
})(typeof window !== 'undefined' ? window : globalThis);
