// Built by Hari - MIT License
'use strict';
/**
 * Stand-in for the kit's Nearby share package until it is vendored into win/vendor. It has the same shape the agent
 * expects ({listPeers, send}) and always says it is not installed, so "send this to my phone" gets an honest answer
 * instead of a crash. Swap this one file for the real package when it lands.
 */
function createNearbyStub() {
  const fail = () => Object.assign(new Error('Nearby share is not installed in this build yet.'), { code: 'not_installed' });
  return { installed: false, listPeers: async () => { throw fail(); }, send: async () => { throw fail(); } };
}
module.exports = { createNearbyStub };
