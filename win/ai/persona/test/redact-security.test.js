// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { redact } = require('../src/redact');

test('secrets: API keys, tokens, private keys and "password: x" are blanked', () => {
  const cases = [
    'my key is sk-ant-api03-abcdefghijklmnopqrstuvwx ok', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789 here', 'AKIAABCDEFGHIJKLMNOP is aws',
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop',
    'password: hunter2secret', 'the wifi passcode is blue-horse-77', 'api_key = 12345abcde', 'token=zzzzzzzzzz',
  ];
  for (const c of cases) assert.match(redact(c), /\[secret\]/, c);
  for (const c of cases) assert.ok(!/hunter2|blue-horse|12345abcde|zzzzzzzzzz|abcdefghijklmnop/.test(redact(c)), c);
  const pem = 'before\n-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\nafter';
  assert.equal(redact(pem), 'before\n[secret]\nafter');
  assert.ok(!/MIIEv/.test(redact('-----BEGIN RSA PRIVATE KEY-----\nMIIEvQ')), 'an unterminated key block is cut to the end');
});

test('linear time: a megabyte of hostile text finishes quickly (the old patterns took minutes)', () => {
  const hostile = ['1 '.repeat(500000), '9'.repeat(1000000), 'a.'.repeat(500000), 'a'.repeat(1000000) + '@', '12 '.repeat(300000) + 'Street '];
  for (const t of hostile) {
    const t0 = Date.now();
    redact(t);
    assert.ok(Date.now() - t0 < 8000, `took ${Date.now() - t0} ms`);
  }
});

test('size cap and time budget fail closed (the rest is dropped, never passed on unredacted)', () => {
  const capped = redact('word '.repeat(100), { maxChars: 50 });
  assert.ok(capped.length < 200 && /too long/.test(capped));
  let t = 0;
  const out = redact(Array.from({ length: 50 }, (_, i) => `line ${i} 07700 900123`).join('\n'), { now: () => (t += 1000), budgetMs: 5000 });
  assert.match(out, /ran out of time/);
  assert.ok(!/900123/.test(out));
});

test('existing redactions still work across a long line cut into windows', () => {
  const long = ('filler words here ').repeat(60) + 'call 07700 900123 or mail a.b@example.com ' + ('more filler ').repeat(60);
  const r = redact(long);
  assert.ok(r.includes('[phone]') && r.includes('[email]') && !/900123|a\.b@/.test(r));
});
