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

const can = fs.readFileSync(path.join(root, 'canonical-url.js'), 'utf8');
must('vm-phone mark', /vm-phone/.test(can));
must('viewport inject', /device-width/.test(can));

const shell = fs.readFileSync(path.join(root, 'shell.css'), 'utf8');
must('touch media', /pointer:\s*coarse/.test(shell));
must('vm-phone css', /html\.vm-phone \.app-shell/.test(shell));

const drv = fs.readFileSync(path.join(root, 'driver.html'), 'utf8');
must('drvSelected', /let drvSelected/.test(drv));
must('viewport before script', /<meta name="viewport"[\s\S]{0,120}<script src="canonical-url/.test(drv));
must('shell v43', /shell\.css\?v=43/.test(drv));

const vs = fs.readFileSync(path.join(root, 'vm_server.py'), 'utf8');
must('m175', /VM_BUILD = "m175"/.test(vs));

const idx = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
must('index m175', /__VM_BUILD = 'm175'/.test(idx));

if (!process.exitCode) console.log('Smoke m175 mobile OK');
