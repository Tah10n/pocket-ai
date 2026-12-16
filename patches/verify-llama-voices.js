// Stable llama.rn no longer ships the RC's reference voices. Check both
// executable layouts and maps so a stale incremental install fails closed.
const fs = require('node:fs');
const path = require('node:path');
const { hashSource, VERSION } = require('./llama-rn-0.13.0');

const SPEECH_FILES = {
  "src/tts.ts": "97b0cea51edb352d6b191e1e95594546138072426a54e23033d49215edbd6760",
  "lib/commonjs/tts.js": "e249f3dfbc10019d18a5e47daba1bb135ef83fb8610260c71dd577c472963bdd",
  "lib/module/tts.js": "e249f3dfbc10019d18a5e47daba1bb135ef83fb8610260c71dd577c472963bdd",
  "lib/commonjs/tts.js.map": "5f4c73628630de0d4afca19d49c36bd1d65c228ec1ab1ad5c3f5cf0be656381b",
  "lib/module/tts.js.map": "5f4c73628630de0d4afca19d49c36bd1d65c228ec1ab1ad5c3f5cf0be656381b",
  "lib/module/index.js.map": "d780b2f451000c2132f8e98f152a4f1d2f29440bf15021119149a9d5505a1ba9",
  "lib/commonjs/index.js.map": "c194c4f27aa4c06413306e8d7f4c262ddfff55cb94aa0e04014b30c69d333b3d"
};
const LEGACY_FILES = [
  "src/tts-voices.ts",
  "lib/commonjs/tts-voices.js",
  "lib/commonjs/tts-voices.js.map",
  "lib/module/tts-voices.js",
  "lib/module/tts-voices.js.map",
  "lib/typescript/tts-voices.d.ts"
];

function verifyLlamaVoiceSources(root = path.resolve(__dirname, '..')) {
  const installed = path.join(root, 'node_modules', 'llama.rn');
  if (JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).version !== VERSION) {
    throw new Error('Unexpected installed voice source version.');
  }
  for (const relative of LEGACY_FILES) {
    if (fs.existsSync(path.join(installed, relative))) {
      throw new Error('Legacy voice data is present. Reinstall dependencies with npm ci.');
    }
  }
  for (const [relative, expected] of Object.entries(SPEECH_FILES)) {
    if (hashSource(fs.readFileSync(path.join(installed, relative), 'utf8')) !== expected) {
      throw new Error('Unexpected llama.rn voice source: ' + relative);
    }
  }
  return { ...SPEECH_FILES };
}
if (require.main === module) {
  verifyLlamaVoiceSources();
  console.log('Pinned llama.rn voice sources verified.');
}
module.exports = { SPEECH_FILES, LEGACY_FILES, verifyLlamaVoiceSources };
