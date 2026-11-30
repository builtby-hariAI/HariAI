// Built by Hari - MIT License
'use strict';
// Writes the cross-language JSON vectors: node services/sync/tools/gen-vectors.js [outDir ...]
// Default output: the Swift package's test folder in this repo (apple/Packages/HariAICore/Tests/HariAICoreTests/Vectors).
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../test/vectors');

const DEFAULT_OUT = path.resolve(__dirname, '..', '..', '..', '..', 'apple', 'Packages', 'HariAICore', 'Tests', 'HariAICoreTests', 'Vectors');
(async () => {
  const files = await build();
  for (const dir of process.argv.length > 2 ? process.argv.slice(2) : [DEFAULT_OUT]) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), JSON.stringify(data, null, 2) + '\n');
    console.log(`wrote ${Object.keys(files).length} files to ${dir}`);
  }
})().catch((e) => { console.error(e); process.exit(1); });
