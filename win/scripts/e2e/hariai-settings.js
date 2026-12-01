// Built by Hari - MIT License
// HariAI e2e for the kit harness: Settings > AI shows Assistant, Memory (+ Learned today), Pair a device and Natural voice; About shows Licenses.
//   cd <kit-e2e>/packages/e2e && node run.js <this file>
'use strict';
const path = require('node:path');
const E2E = process.env.KIT_E2E_DIR || 'G:/Developer/Projects/_wt/kit-e2e/packages/e2e';
const mock = require(path.join(E2E, 'mock-ollama'));
module.exports = {
  name: 'hariai-settings',
  appDir: process.env.HARIAI_DIR || path.resolve(__dirname, '..', '..'),
  setup: async (ctx) => { ctx.mock = await mock.start(); },
  teardown: async (ctx) => { await ctx.mock.close(); },
  env: (ctx) => ({ HARIAI_USER_DATA: ctx.userData, HARIAI_OLLAMA_HOST: ctx.mock.host }),
  steps: [
    { expect: { text: 'This was made for you.' }, label: 'app opens on the welcome' },
    { click: { role: 'button', name: 'Continue' }, label: 'welcome: continue' },
    { expect: { text: 'What should we call you?' }, label: 'first-run cards' },
    { click: { role: 'button', name: 'Chat' }, label: 'skip to chat' },
    { click: { role: 'button', name: 'Settings' }, label: 'open Settings' },
    { label: 'Assistant page', fn: async (ctx, page) => { await page.getByRole('button', { name: 'Assistant' }).click(); } },
    { expect: { role: 'heading', name: 'Assistant' }, label: 'Assistant page title' },
    { expect: { label: 'Assistant name' }, label: 'name field' },
    { label: 'Memory page', fn: async (ctx, page) => { await page.getByRole('button', { name: 'Memory' }).click(); } },
    { expect: { role: 'heading', name: 'Memory' }, label: 'Memory section' },
    { expect: { role: 'heading', name: 'Learned today' }, label: 'Learned today card' },
    { expect: { role: 'button', name: 'Clear all' }, label: 'Clear all button' },
    { label: 'Devices page', fn: async (ctx, page) => { await page.getByRole('button', { name: 'Devices' }).click(); } },
    { expect: { role: 'heading', name: 'Pair a device' }, label: 'Pair a device section' },
    { label: 'Voice page', fn: async (ctx, page) => { await page.getByRole('button', { name: 'Voice' }).click(); } },
    { expect: { role: 'button', name: 'Install natural voice' }, label: 'Natural voice button' },
    { label: 'licence screen before install', fn: async (ctx, page) => {
        await page.getByRole('button', { name: 'Install natural voice' }).click();
        await page.getByText('This optional voice uses eSpeak NG, GPL-3. It runs as a separate program on your PC.').waitFor({ timeout: 5000 });
      } },
    { label: 'rename the assistant', fn: async (ctx, page) => {
        await page.getByRole('button', { name: 'Assistant' }).click();
        await page.getByLabel('Assistant name').fill('Primus'); await page.getByRole('button', { name: 'Save name' }).click();
        await page.getByText('The assistant is now called Primus.').waitFor({ timeout: 5000 });
        await page.waitForFunction(() => document.querySelector('.ap-brand').textContent === 'Primus', null, { timeout: 5000 });
      } },
    { label: 'public build: no Hari style button', fn: async (ctx, page) => { if (await page.getByRole('button', { name: "Use Hari's style" }).count()) throw new Error('the friend build shows the Hari style button'); } },
    { label: 'pairing shows code area after Show my code (or a clear message)', fn: async (ctx, page) => {
        await page.getByRole('button', { name: 'Devices' }).click();
        await page.getByRole('button', { name: 'Show my code' }).click();
        await page.locator('.pr-status').filter({ hasText: /Waiting for the other device|Tailscale is not running|Pairing stopped/ }).waitFor({ timeout: 8000 });
      } },
    { screenshot: 'settings-ai' },
    { label: 'About > Licenses', fn: async (ctx, page) => {
        await page.getByRole('button', { name: 'About' }).click();
        await page.getByRole('button', { name: 'Show licenses' }).click();
        await page.getByText('electron-updater').first().waitFor({ timeout: 5000 });
      } },
    { screenshot: 'about-licenses' },
  ],
};
