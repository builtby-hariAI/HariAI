// Built by Hari - MIT License
// HariAI e2e scenario for the kit harness (kit-e2e/packages/e2e): the voice orb shows the robot face (<hari-face face-style="minimal">).
//   cd <kit-e2e>/packages/e2e && node run.js <this file> [--ram 10]
// The app under test is THIS win/ folder, run with its own node_modules Electron. Ollama is mocked (the harness mock). Temp profile only.
'use strict';
const path = require('node:path');
const E2E = process.env.KIT_E2E_DIR || 'G:/Developer/Projects/_wt/kit-e2e/packages/e2e';
const mock = require(path.join(E2E, 'mock-ollama'));

module.exports = {
  name: 'hariai-face',
  appDir: process.env.HARIAI_DIR || path.resolve(__dirname, '..', '..'),
  setup: async (ctx) => { ctx.mock = await mock.start(); },
  teardown: async (ctx) => { await ctx.mock.close(); },
  env: (ctx) => ({ HARIAI_USER_DATA: ctx.userData, HARIAI_OLLAMA_HOST: ctx.mock.host }),
  steps: [
    { expect: { text: 'This was made for you.' }, label: 'app opens on the welcome' },
    { click: { role: 'button', name: 'Continue' }, label: 'welcome: continue' },
    { expect: { text: 'What should we call you?' }, label: 'first-run cards' },
    { click: { role: 'button', name: 'Chat' }, label: 'skip to chat' },
    { expect: { css: '.hari-orb__btn' }, label: 'voice orb is in the chat header' },
    { label: 'orb uses <hari-face face-style="minimal">, defined and drawn', timeout: 10000, fn: async (ctx, page) => {
        await page.waitForFunction(() => { const f = document.querySelector('.hari-orb__btn hari-face'); return f && f.shadowRoot && f.shadowRoot.querySelector('svg'); }, null, { timeout: 8000 });
        const r = await page.evaluate(() => {
          const f = document.querySelector('.hari-orb__btn hari-face'); const b = f.getBoundingClientRect(); const svg = f.shadowRoot.querySelector('svg');
          return { defined: !!customElements.get('hari-face'), style: f.getAttribute('face-style'), w: b.width, h: b.height, shapes: svg.querySelectorAll('rect,circle,ellipse,path').length,
                   rootFace: document.querySelector('.hari-orb').classList.contains('hari-orb--face'), hidden: f.getAttribute('aria-hidden'), icon: !!document.querySelector('.hari-orb__btn > svg') };
        });
        ctx.extra.face = r;
        if (!r.defined || r.style !== 'minimal') throw new Error('face not defined as minimal: ' + JSON.stringify(r));
        if (r.w < 40 || r.h < 40) throw new Error('face has no size: ' + JSON.stringify(r));
        if (r.shapes < 2) throw new Error('face draws no shapes (eyes): ' + JSON.stringify(r));
        if (!r.rootFace || r.icon) throw new Error('orb still shows the plain icon: ' + JSON.stringify(r));
        if (r.hidden !== 'true') throw new Error('face must be hidden from screen readers (the button has the name)');
      } },
    { label: 'face follows the orb state (asleep eyes when locked / idle state attribute set)', fn: async (ctx, page) => {
        const s = await page.evaluate(() => document.querySelector('.hari-orb__btn hari-face').getAttribute('state'));
        if (!['idle', 'sleep'].includes(s)) throw new Error('unexpected face state ' + s);
      } },
    { screenshot: 'orb-with-face' },
    { label: 'zoomed screenshot of the orb', fn: async (ctx, page) => {
        await page.locator('.hari-orb__btn').screenshot({ path: path.join(ctx.outDir, 'orb-closeup.png') });
      } },
  ],
};
