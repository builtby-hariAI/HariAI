// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseWhatsApp, parseImessageCsv, parseImessageHtml, parseDiscord, parsePlainText, detectFormat, isoDate } = require('../src/parsers');

// All samples below are invented.
const WA_ANDROID = [
  '12/03/2024, 10:15 - Messages and calls are end-to-end encrypted.',
  '12/03/2024, 10:15 - Alex Example: hey there!',
  'second line of the same message',
  '12/03/2024, 10:16 - Sam Sample: <Media omitted>',
  '13/03/2024, 9:02 pm - Sam Sample: lol ok',
  '13/03/2024, 9:03 pm - Sam Sample changed the subject to "Test"',
].join('\n');
const WA_IOS = '[3/13/24, 21:04:10] Alex Example: iOS style \u{1F600}\n[3/13/24, 9:04:11\u202fPM] Sam Sample: another';

test('whatsapp android: multi-line, skips media and system lines', () => {
  const { messages } = parseWhatsApp(WA_ANDROID);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].author, 'Alex Example');
  assert.equal(messages[0].text, 'hey there!\nsecond line of the same message');
  assert.equal(messages[0].date, '2024-03-12');
  assert.equal(messages[1].text, 'lol ok');
});

test('whatsapp ios brackets, 2-digit year, narrow nbsp', () => {
  const { messages } = parseWhatsApp(WA_IOS);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].date, '2024-03-13'); // 13 > 12 so month-first
  assert.equal(messages[1].author, 'Sam Sample');
});

const CSV = 'Message Date,Type,Sender Name,Text\n' +
  '2024-03-12 10:00:00,Outgoing,Me,"hello, world"\n' +
  '2024-03-12 10:01:00,Incoming,Jamie Test,"she said ""hi""\nsecond line"\n' +
  '2024-03-12 10:02:00,Incoming,Jamie Test,\n';
test('imessage csv: quotes, newlines, direction, empty rows', () => {
  const { messages } = parseImessageCsv(CSV);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].fromMe, true);
  assert.equal(messages[1].text, 'she said "hi"\nsecond line');
  assert.equal(messages[1].author, 'Jamie Test');
});
test('imessage csv: is_from_me column variant', () => {
  const { messages } = parseImessageCsv('date,sender,is_from_me,text\n2024-01-02,+0,1,mine\n2024-01-02,Pat,0,theirs\n');
  assert.deepEqual(messages.map((m) => m.fromMe), [true, false]);
});
test('imessage csv without a text column is an error', () => {
  assert.throws(() => parseImessageCsv('a,b\n1,2\n'), /no text/);
});

const HTML = `<html><body>
<div class="message"><div class="sent iMessage"><p><span class="timestamp">Mar 12, 2024  10:00:00 AM</span><span class="sender">Me</span></p>
<div class="message_part"><span class="bubble">Tom &amp; Jerry <b>rock</b></span></div></div></div>
<div class="message"><div class="received"><p><span class="timestamp">Mar 12, 2024  10:01:00 AM</span><span class="sender">Robin Fake</span></p>
<div class="message_part"><span class="bubble">reply&#39;s here</span></div></div></div>
</body></html>`;
test('imessage html: sent/received, entities, tags', () => {
  const { messages } = parseImessageHtml(HTML);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, 'Tom & Jerry rock');
  assert.equal(messages[0].fromMe, true);
  assert.equal(messages[1].author, 'Robin Fake');
  assert.equal(messages[1].text, "reply's here");
});

test('discord: DiscordChatExporter shape, skips bots and empty', () => {
  const j = JSON.stringify({ messages: [
    { timestamp: '2024-03-12T10:00:00+00:00', content: 'gm', author: { name: 'alexfake', nickname: 'Alex' } },
    { timestamp: '2024-03-12T10:01:00+00:00', content: 'beep', author: { name: 'bot', isBot: true } },
    { timestamp: '2024-03-12T10:02:00+00:00', content: '', author: { name: 'x' } },
  ] });
  const { messages } = parseDiscord(j);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].author, 'Alex');
  assert.equal(messages[0].date, '2024-03-12');
});
test('discord: data package array is all owner', () => {
  const { messages } = parseDiscord(JSON.stringify([{ ID: '1', Timestamp: '2024-03-12 10:00:00', Contents: 'mine' }]));
  assert.equal(messages[0].fromMe, true);
});

test('plain text and BOM', () => {
  assert.equal(parsePlainText('\uFEFFhello\r\nthere').messages[0].text, 'hello\nthere');
  assert.equal(parsePlainText('  ').messages.length, 0);
});

test('detectFormat', () => {
  assert.equal(detectFormat('chat.txt', WA_ANDROID), 'whatsapp');
  assert.equal(detectFormat('C:\\Users\\x\\chat.txt', WA_IOS), 'whatsapp');
  assert.equal(detectFormat('a.json', '{}'), 'discord');
  assert.equal(detectFormat('a.csv', ''), 'imessage-csv');
  assert.equal(detectFormat('a.html', ''), 'imessage-html');
  assert.equal(detectFormat('notes.txt', 'just words'), 'text');
});

test('isoDate', () => {
  assert.equal(isoDate('25/12/2023'), '2023-12-25');
  assert.equal(isoDate('12/25/2023'), '2023-12-25');
  assert.equal(isoDate('nonsense'), null);
});
