const fs = require('fs'), path = require('path'), crypto = require('crypto');
module.exports = function loadEngine(dir) {
  const cfgSrc = fs.readFileSync(path.join(dir, 'config.js'), 'utf8');
  const anaSrc = fs.readFileSync(path.join(dir, 'analysis.js'), 'utf8');
  const hashes = JSON.parse(fs.readFileSync(path.join(dir, '../tests/atb/ENGINE_HASHES.json'), 'utf8'));
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const mine = { 'config.js': sha(cfgSrc), 'analysis.js': sha(anaSrc) };
  const { CONFIG, SMCAnalysis } = new Function(cfgSrc + '\n' + anaSrc + '\nreturn { CONFIG, SMCAnalysis };')();
  return { CONFIG, SMCAnalysis, cfgSrc, anaSrc, mine, hashes };
};
