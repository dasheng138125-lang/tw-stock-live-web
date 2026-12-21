// Rebrand to 達達即時看盤 + SEO (user 2026-12-21): title/meta/OG/JSON-LD,
// robots.txt, sitemap.xml, noscript intro, manifest + tab-title brand.
// Static checks only (no network).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const read = p => fs.readFileSync(path.join(WEB, p), 'utf8');

const html = read('index.html');
ok(html.includes('<title>達達即時看盤｜台股即時報價・技術分析・企鵝操盤</title>'), 'title rebranded');
ok(html.includes('name="description"') && html.includes('台股即時看盤') && html.includes('十日線'), 'meta description with keywords');
ok(html.includes('name="keywords"') && html.includes('卡位提醒') && html.includes('企鵝操盤'), 'meta keywords');
ok(html.includes('rel="canonical" href="https://dasheng138125-lang.github.io/tw-stock-live-web/"'), 'canonical URL unchanged');
ok(html.includes('property="og:title"') && html.includes('達達即時看盤'), 'OpenGraph title');
ok(html.includes('property="og:image"') && html.includes('assets/icon-512.png'), 'OpenGraph image');
ok(html.includes('name="twitter:card"'), 'Twitter card');
ok(html.includes('"@type":"WebApplication"') && html.includes('"name":"達達即時看盤"'), 'JSON-LD WebApplication');
ok(html.includes('google-site-verification') && html.includes('REPLACE_WITH_VERIFICATION_CODE'), 'Search Console verification slot present (placeholder, not a real code)');
const verifMatch = html.match(/<meta name="google-site-verification" content="([^"]*)">/);
ok(!!verifMatch && verifMatch[1] === 'REPLACE_WITH_VERIFICATION_CODE', 'no invented verification code');
ok(html.includes('name="apple-mobile-web-app-title" content="達達即時看盤"'), 'apple-mobile-web-app-title');
ok(html.includes('<h1 class="brand-name">達達即時看盤</h1>'), 'brand h1 in initial HTML');
ok(html.includes('<span class="brand-sub">台股即時看盤</span>'), 'subtitle keeps 台股即時看盤 keyword');
ok(html.includes('<noscript>') && html.includes('卡位提醒') && html.includes('企鵝操盤虛擬模擬'), 'noscript intro with features');
ok(html.includes('達達即時看盤（台股即時看盤）・網頁版'), 'about text rebranded');
ok(!html.includes('?v=33') && html.includes('?v=42'), 'asset versions bumped to v35');

const robots = read('robots.txt');
ok(robots.includes('User-agent: *') && robots.includes('Allow: /'), 'robots allows all');
ok(robots.includes('Sitemap: https://dasheng138125-lang.github.io/tw-stock-live-web/sitemap.xml'), 'robots sitemap ref');

const sitemap = read('sitemap.xml');
ok(sitemap.includes('<loc>https://dasheng138125-lang.github.io/tw-stock-live-web/</loc>'), 'sitemap root URL');
ok(sitemap.includes('sitemaps.org/schemas/sitemap/0.9'), 'sitemap schema');

const manifest = JSON.parse(read('manifest.webmanifest'));
ok(manifest.name === '達達即時看盤', 'manifest name');
ok(manifest.short_name === '達達即時看盤', 'manifest short_name');
ok(manifest.description.includes('達達即時看盤'), 'manifest description');

const app = read('js/app.js');
ok(app.includes("const BASE_TITLE = '達達即時看盤';"), 'tab title base rebranded');
ok(app.includes('達達即時看盤網頁版') && app.includes('達達即時看盤・網頁版'), 'share-card footers rebranded');
ok(app.includes('網頁版 v1.1.33'), 'about version v1.1.29');
ok(app.includes('改名「達達即時看盤」'), 'about rebrand note');

const sw = read('sw.js');
ok(sw.includes('twstock-web-v42'), 'SW v37');
ok(sw.includes('?v=42'), 'SW shell v35');

const css = read('css/app.css');
ok(css.includes('.brand-name') && css.includes('.brand-sub'), 'brand CSS');

console.log(`seo-rebrand: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
