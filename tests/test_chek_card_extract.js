/**
 * Chek karta extract — JS ↔ Python parity smoke tests (node).
 * Run: node tests/test_chek_card_extract.js
 */
'use strict';

function extractCardFromText(text) {
  const s = String(text || '');
  if (!s) return '';
  const lineRe = /(?:karta|card|pan|humo|uzcard|visa|mastercard|pl\.?\s*karta)/i;
  const maskOnLine = /(?:(\d{4})\s*)?[*\u2022•xX.]{2,8}\s*(\d{4})/gi;
  const lines = s.split(/[\r\n]+/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!lineRe.test(line)) continue;
    let first4 = '';
    let last4 = '';
    let mm;
    maskOnLine.lastIndex = 0;
    while ((mm = maskOnLine.exec(line))) {
      if (mm[1]) first4 = mm[1];
      last4 = mm[2] || '';
    }
    if (last4) return last4;
    const bare = line.match(/(?:karta|card|pan)\s*[:№]?\s*(\d{4})\b/i);
    if (bare) return bare[1];
  }
  const blockRe = /(?:karta|card|pan|humo|uzcard|visa|mastercard|pl\.?\s*karta)[^0-9\n]{0,40}((?:\d{4}|\*{4}|X{4}|•{4})(?:\s*(?:\d{4}|\*{4}|X{4}|•{4})){1,4})/ig;
  let bm;
  let lastBlock = '';
  while ((bm = blockRe.exec(s))) {
    const chunk = String(bm[1] || '');
    if (!/[*•xX]/i.test(chunk)) continue;
    const groups = chunk.match(/\d{4}/g);
    if (groups && groups.length) lastBlock = groups[groups.length - 1];
  }
  if (lastBlock) return lastBlock;
  const maskRe = /(?:(?:\d{4})\s*[*\u2022•xX.]{2,8}\s*(\d{4})|(?:[*•xX]{4}|XXXX)\s*(\d{4}))/gi;
  let m;
  let last = '';
  while ((m = maskRe.exec(s))) last = m[1] || m[2] || '';
  return last || '';
}

const cases = [
  ['Karta: HUMO **** 5614 **** 8405', '8405'],
  ['HUMO **** 5614 **** 8405', '8405'],
  ['PL.KARTA UZCARD\n8600 **** 7788\nJAMI: 10000', '7788'],
  ["HUMO to'lov 2026-12-08", ''],
  ['CHINOBOD\nKarta:\nHUMO **** 5614 **** 8405\nJAMI 180000', '8405'],
  ['**** 1234 **** 9876', '9876'],
  ['Karta: 4412', '4412'],
  ['Terminal LG420211605761 Chek 19094', ''],
];

let failed = 0;
cases.forEach(([input, want], i) => {
  const got = extractCardFromText(input);
  const ok = got === want;
  if (!ok) {
    failed += 1;
    console.error('FAIL', i + 1, { input, want, got });
  } else {
    console.log('OK', i + 1, want || '(empty)');
  }
});

if (failed) {
  console.error('Failed:', failed);
  process.exit(1);
}
console.log('All', cases.length, 'card extract tests passed');
