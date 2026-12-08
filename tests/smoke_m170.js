'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

function must(name, cond) {
  if (!cond) {
    console.error('FAIL', name);
    process.exitCode = 1;
  } else {
    console.log('OK', name);
  }
}

require('./test_chek_card_extract.js');

const js = fs.readFileSync(path.join(root, 'cheks.js'), 'utf8');
must('fromOcr flag', /fromOcr:\s*true/.test(js));
must('ocr-shot button', /chek-ocr-shot/.test(js));
must('no manual card input', !/id=["']chek-manual-card["']/.test(js));
must('parallel ocr', /ocrPromise/.test(js));
must('extractCardFromText', /extractCardFromText\s*\(/.test(js));
must('captureVideoShot', /captureVideoShot/.test(js));
must('year-safe mask', /yil\/vaqt|maska ustun/i.test(js) || /Yil kartaga|maskOnLine/.test(js));

const py = fs.readFileSync(path.join(root, 'cheks.py'), 'utf8');
must('cheks.py extract harden', py.includes('yil/vaqt') && py.includes('extract_card_from_text'));

const vs = fs.readFileSync(path.join(root, 'vm_server.py'), 'utf8');
must('VM_BUILD m170', /VM_BUILD = "m170"/.test(vs));
must('ocr apply helper', /_apply_ocr_card_from_body/.test(vs));
must('month OCC', /_save_fuel_month_unlocked/.test(vs));
must('month snapshots', /list_fuel_month_snapshots/.test(vs));
must('block manual card', /qo.lda yozib bo.lmaydi/.test(vs));
must('vehicles OCC skip', /vehicles skipped — stale rev|stale rev.*vehicles/.test(vs));
must('same_origin CSRF', /same_origin_ok/.test(vs));

const idx = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
must('index m170', /__VM_BUILD = 'm170'/.test(idx));
must('cheks.js v40', /cheks\.js\?v=40/.test(idx));

if (process.exitCode) {
  console.error('Smoke failed');
} else {
  console.log('Smoke m170 passed');
}
