const fs = require('node:fs');
const path = require('node:path');
const { BUILD_FILES, SOURCE_PATCHES, applyReplacements, hashSource } = require('../../patches/llama-rn-0.13.0');

// Copy the pinned patch inputs and their source/build contracts only,
// never binaries or the dependency tree. Reversal also accepts partial installs.
function copyLlamaPatchSources(root, { pristine = false } = {}) {
  const installed = path.resolve(__dirname, '../../node_modules/llama.rn');
  for (const relative of [...SOURCE_PATCHES.map((patch) => patch.source), ...Object.keys(BUILD_FILES)]) {
    const target = path.join(root, 'node_modules/llama.rn', relative);
    let text = fs.readFileSync(path.join(installed, relative), 'utf8').replace(/\r\n/gu, '\n');
    const patch = SOURCE_PATCHES.find((entry) => entry.source === relative);
    const installedHash = hashSource(text);
    const pristineHash = patch ? patch.beforeSha256 : BUILD_FILES[relative];
    if (installedHash !== pristineHash && installedHash !== patch?.afterSha256) {
      throw new Error('Unknown installed llama.rn fixture source: ' + relative);
    }
    if (patch && installedHash === patch.afterSha256) {
      for (const [before, after] of [...patch.replacements].reverse()) {
        text = text.replace(after, () => before);
      }
      if (hashSource(text) !== pristineHash) {
        throw new Error('Unable to reconstruct pristine llama.rn fixture source: ' + relative);
      }
    }
    if (patch && !pristine) {
      text = applyReplacements(text, patch.replacements);
      if (hashSource(text) !== patch.afterSha256) {
        throw new Error('Unable to reconstruct patched llama.rn fixture source: ' + relative);
      }
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
}

module.exports = { copyLlamaPatchSources };
