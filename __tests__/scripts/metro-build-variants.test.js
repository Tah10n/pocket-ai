const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = path.resolve(__dirname, '../../metro.config.js');
const configScript = new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file });

function configFor(env, upstream = 'expo', blockList) {
  const module = { exports: {} };
  const dependencies = {
    'node:crypto': require('node:crypto'),
    'expo/metro-config': { getDefaultConfig: () => ({ cacheVersion: upstream, resolver: { blockList } }) },
    'nativewind/metro': { withNativeWind: config => config },
  };
  configScript.runInNewContext({
    __dirname: path.dirname(file), process: { env }, module,
    require: name => dependencies[name],
  });
  return module.exports;
}

function variant(env, upstream) {
  return configFor(env, upstream).cacheVersion;
}

it('excludes volatile native output on both path styles and preserves upstream exclusions', () => {
  const base = /[\\/]custom-cache[\\/]/;
  for (const blockList of [base, [base]]) {
    const rules = configFor({}, 'expo', blockList).resolver.blockList;
    const ignored = file => rules.some(rule => rule.test(file));
    expect(ignored('node_modules/lib/android/build/kotlin/cache/inputs')).toBe(true);
    expect(ignored('C:\\app\\modules\\lib\\android\\.cxx\\Release')).toBe(true);
    expect(ignored('/app/android/app/build')).toBe(true);
    expect(ignored('/app/custom-cache/a')).toBe(true);
    expect(ignored('/app/android/app/src/main/App.ts')).toBe(false);
    expect(ignored('node_modules/lib/build/index.js')).toBe(false);
    expect(ignored('src/android/buildVariant.ts')).toBe(false);
  }
});

it('isolates shipping, manual QA and automated QA even with a warm Metro transform cache', () => {
  const automation = { EXPO_PUBLIC_ANDROID_QA: '1', EXPO_PUBLIC_ANDROID_QA_DOCUMENTS: '1',
    EXPO_PUBLIC_ANDROID_QA_SHOW_CONTROLS: '1' };
  const manual = { ...automation, EXPO_PUBLIC_ANDROID_QA_SHOW_CONTROLS: '0' };
  const shipping = variant({});
  const versions = [
    shipping, variant(automation), variant(manual), variant({ EXPO_PUBLIC_ANDROID_QA: '1' }),
    variant({ ...automation, EXPO_NO_CLIENT_ENV_VARS: '1' }),
    variant({ ...automation, EXPO_PUBLIC_LLAMA_NATIVE_LOGS: '1' }),
  ];
  expect(new Set(versions).size).toBe(versions.length);
  expect(variant({})).toBe(shipping);
  expect(variant(automation)).not.toBe(variant(automation, 'different-expo'));
});

it('is deterministic, ignores unrelated variables and never embeds raw public values in the key', () => {
  const values = { EXPO_PUBLIC_Z: 'qa-setting', EXPO_PUBLIC_A: 'user-setting' };
  const key = variant(values);
  expect(key).toMatch(/^expo:pocket-ai:[a-f0-9]{64}$/u);
  expect(variant({ EXPO_PUBLIC_A: 'user-setting', OTHER: 'ignored', EXPO_PUBLIC_Z: 'qa-setting' })).toBe(key);
  expect(variant({ EXPO_PUBLIC_A: 'user-setting' })).not.toBe(key);
});
