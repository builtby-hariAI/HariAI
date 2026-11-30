// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PushToTalk } = require('../src/ptt');
const { sinePcm16, pcm16Level, pcm16ToWav } = require('../src/wav');

test('start/push/stop collects audio and emits levels', () => {
  const p = new PushToTalk();
  const levels = [];
  p.on('level', (l) => levels.push(l));
  p.push(sinePcm16(100)); // ignored: not recording
  p.start();
  p.push(sinePcm16(200));
  p.push(sinePcm16(200));
  const pcm = p.stop();
  assert.equal(pcm.length, 2 * 3200 * 2); // 2 x 200 ms at 16 kHz, 2 bytes per sample
  assert.ok(levels[0] > 0.1);
  assert.equal(levels.at(-1), 0);
});

test('too-short clips return null; cancel discards', () => {
  const p = new PushToTalk();
  p.start(); p.push(sinePcm16(50));
  assert.equal(p.stop(), null);
  p.start(); p.push(sinePcm16(500)); p.cancel();
  assert.equal(p.recording, false);
  assert.equal(p.stop(), null);
});

test('max length stops the recording', () => {
  const p = new PushToTalk({ maxSeconds: 1 });
  let limit = false;
  p.on('limit', () => { limit = true; });
  p.start(); p.push(sinePcm16(800)); p.push(sinePcm16(800));
  assert.ok(limit);
  assert.equal(p.recording, false);
});

test('wav header and level of silence', () => {
  const w = pcm16ToWav(Buffer.alloc(320));
  assert.equal(w.length, 364);
  assert.equal(w.readUInt32LE(24), 16000);
  assert.equal(pcm16Level(Buffer.alloc(320)), 0);
});
