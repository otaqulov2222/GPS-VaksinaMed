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
must('hasOfdGps', /hasOfdGps\s*\(/.test(js));
must('needsOfdPlace', /needsOfdPlace\s*\(/.test(js));
must('Manzil row', /Manzil<\/span>/.test(js));
must('no zero GPS display', /hasOfdGps\(r\)/.test(js));
must('fromOcr flag', /fromOcr:\s*true/.test(js));
must('no manual card input', !/id=["']chek-manual-card["']/.test(js));

const py = fs.readFileSync(path.join(root, 'cheks.py'), 'utf8');
must('valid_ofd_coords', /def valid_ofd_coords\(/.test(py));
must('geocode_address_uz', /def geocode_address_uz\(/.test(py));
must('fill_ofd_gps_from_address', /def fill_ofd_gps_from_address\(/.test(py));
must('reject 0.0 comment', /0\.0/.test(py) && /geocode/.test(py));

const vs = fs.readFileSync(path.join(root, 'vm_server.py'), 'utf8');
must('VM_BUILD m174', /VM_BUILD = "m174"/.test(vs));
must('valid_ofd_coords apply', /valid_ofd_coords/.test(vs));
must('missing_address refresh', /missing_address/.test(vs));
must('photon fallback', /_geocode_photon|photon\.komoot/.test(py));
must('fail TTL not permanent', /_GEO_FAIL_TTL/.test(py));
must('placeBlockHtml map', /placeBlockHtml\s*\(/.test(js) && /map-widget/.test(js));
must('mini address', /chek-mini-addr/.test(js));
must('ofd map warn', /Soliq sahifasidagi xarita/.test(js));

const idx = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
must('index m174', /__VM_BUILD = 'm174'/.test(idx));
must('cheks.js v44', /cheks\.js\?v=44/.test(idx));
must('place css', /chek-place-iframe/.test(idx) && /chek-p-addr/.test(idx));

if (process.exitCode) {
  console.error('Smoke failed');
} else {
  console.log('Smoke m174 passed');
}
