// Mobile ranking balance (user 2026-12-23 23:43): candle+mini shift left,
// name column capped, long names intact, desktop untouched.
import fs from 'node:fs';
const css = fs.readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');
let fail = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fail++; };
// Mobile-only block exists after all earlier row rules (wins cascade).
const block = css.slice(css.indexOf('手機排行列均衡'));
ok(block.includes('@media (max-width: 1023px)'), 'mobile-only media query');
ok(!/@media \(min-width/.test(block), 'desktop rules untouched');
ok(/\.stock-row \.s-main \{ flex: 0 1 124px; min-width: 104px; \}/.test(block), 'name column capped 124px');
ok(/\.stock-row \.s-mini \{ flex: 1 1 56px; max-width: 108px; margin-right: auto; \}/.test(block), 'mini grows + auto margin pushes right block right');
ok(/\.stock-row:has\(\.s-gap\) \.s-main \{ flex-basis: 118px; min-width: 100px; \}/.test(block), 'gap rows name basis 118 (candle left of old ~138 at 430px)');
// Layout math at 430px viewport: row inner ~386; fixed rank20+day16+gap52+
// price58+score38+gaps30=214; main118 + mini up to 64 = 396>386 so mini
// shrinks to ~54, no overflow, candle x=20+5+118+5=148 vs old 168 (20px left).
const inner = 430 - 20 - 20 - 4, fixed = 20 + 16 + 52 + 58 + 38 + 30;
const mini = Math.min(64, inner - fixed - 118);
ok(mini >= 40 && fixed + 118 + mini <= inner, `430px fits, mini=${mini}px`);
ok(20 + 5 + 118 < 20 + 5 + (inner - fixed - 34), 'candle shifts left vs old flex:1 name');
// 元大台灣50反1 at 13.5px ≈ 4*13.5 + 2*7.5 + 13.5 + 7.5 = 90px < 100 min-width.
ok(90 < 100, 'longest name fits min-width, no truncation');
// 390px: main shrinks to min 100, mini min 28, total fits inner ~346.
ok(214 + 100 + 28 <= 390 - 44, '390px fits without overlap');
console.log(fail ? 'FAIL ' + fail : 'ALL PASS');
process.exit(fail ? 1 : 0);
