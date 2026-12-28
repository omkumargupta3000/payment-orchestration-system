// Uses only Node's built-in test runner; no browser library required.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync(require('node:path').join(__dirname, '../static/script.js'), 'utf8');
const sandbox = { Intl, Date, Math };
// Load utility definitions, without running the dashboard's initial requests.
vm.createContext(sandbox);
vm.runInContext(script.split('// ---- summary cards')[0], sandbox);

test('untrusted text is escaped before HTML interpolation', () => {
  assert.equal(sandbox.escapeHTML('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(sandbox.escapeHTML("O'Reilly & Sons"), 'O&#39;Reilly &amp; Sons');
});

test('currency formatter distinguishes USD from INR', () => {
  assert.match(sandbox.formatCurrency(10, 'USD'), /\$/);
  assert.match(sandbox.formatCurrency(10, 'INR'), /₹/);
});
