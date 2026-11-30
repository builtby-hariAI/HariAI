// Built by Hari - MIT License
'use strict';
// One whois implementation: the brain's (tailscale whois --json). Re-exported so control code and tests keep their import.
const { createCliWhois, parseWhois } = require('../whois');
module.exports = { createWhois: createCliWhois, parseWhois };
