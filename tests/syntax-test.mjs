// Guard: every shipped JS file must parse (v1.1.46 shipped two paren
// errors that blanked the whole app; tests that only load engine files
// never parsed app.js/chart.js).
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
let fail = 0;
const files = [...readdirSync('js').filter(f => f.endsWith('.js')).map(f => 'js/' + f), 'sw.js'];
for (const f of files) {
  try { new vm.Script(readFileSync(f, 'utf8'), { filename: f }); console.log('PASS parse', f); }
  catch (e) { fail++; console.log('FAIL parse', f, e.message); }
}
console.log(fail ? fail + ' failed' : 'all parse OK');
process.exit(fail ? 1 : 0);
