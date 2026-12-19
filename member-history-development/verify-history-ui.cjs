const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawnSync} = require('child_process');

const html = fs.readFileSync('index.html', 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  .filter(m => m[2].trim() && !/\bsrc\s*=/.test(m[1]));

if (!scripts.length) {
  console.error('STOP: No inline scripts found.');
  process.exit(1);
}

let failed = false;

scripts.forEach((match, i) => {
  const isModule = /\btype\s*=\s*["']module["']/i.test(match[1]);
  const file = path.join(os.tmpdir(), `benz-history-check-${i}.${isModule ? 'mjs' : 'js'}`);
  fs.writeFileSync(file, match[2]);
  const result = spawnSync(process.execPath, ['--check', file], {encoding:'utf8'});
  if (result.status !== 0) {
    failed = true;
    console.error(`FAIL: Inline script ${i + 1}`);
    console.error(result.stderr);
  } else {
    console.log(`PASS: Inline script ${i + 1}`);
  }
  fs.unlinkSync(file);
});

if (failed) process.exit(1);
console.log('PASS: All inline JavaScript syntax checks completed.');
