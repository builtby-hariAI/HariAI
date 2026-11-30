// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { redact } = require('../src/redact');

test('emails', () => assert.equal(redact('mail me at jo.fake+x@example.co.uk now'), 'mail me at [email] now'));

test('phone numbers in several formats', () => {
  for (const p of ['+44 7700 900123', '(555) 010-9999', '555-010-9999', '+91 98765 43210', '07700 900123']) {
    assert.equal(redact(`call ${p} please`), 'call [phone] please', p);
  }
});

test('card numbers', () => {
  assert.equal(redact('card 4111 1111 1111 1111 exp'), 'card [card] exp');
  assert.equal(redact('4111-1111-1111-1111'), '[card]');
  assert.equal(redact('4111111111111111'), '[card]');
});

test('addresses and postcodes', () => {
  assert.match(redact('I live at 221 Baker Street, London NW1 6XE ok'), /\[address\]/);
  assert.ok(!/Baker/.test(redact('I live at 221 Baker Street, London NW1 6XE ok')));
  assert.ok(!/Maple/.test(redact('send to 42 Maple Avenue Springfield 12345')));
  assert.equal(redact('SW1A 1AA'), '[address]');
});

test('iban', () => assert.equal(redact('GB82 WEST 1234 5698 7654 32'), '[iban]'));

test('leaves ordinary text, dates and short numbers alone', () => {
  const t = 'Met on 2024-03-12 at 10:15, bought 3 apples for 12.50 in room 204. Score 100-200.';
  assert.equal(redact(t), t);
});

test('empty input', () => { assert.equal(redact(null), ''); assert.equal(redact(''), ''); });
