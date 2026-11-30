// Built by Hari - MIT License
// Fake OS speech: argv[2] = text, argv[3] = output file.
require('node:fs').writeFileSync(process.argv[3], 'RIFFfake:' + process.argv[2]);
