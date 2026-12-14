const { createHash } = require("node:crypto");
const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

const config = getDefaultConfig(__dirname);

// Kotlin and CMake replace these directories while Metro is crawling the
// project. Native build outputs are not modules or public static assets.
const androidOutputs = /(?:^|[\\/])android[\\/](?:app[\\/])?(?:build|\.cxx|\.gradle)(?:[\\/]|$)/;
config.resolver.blockList = [androidOutputs].concat(config.resolver.blockList ?? []);

// Expo inlines public variables into individual modules. A shared transform
// cache must never carry QA controls or model bootstrap code across builds.
const publicBuildInputs = Object.keys(process.env)
  .filter(key => key.startsWith("EXPO_PUBLIC_") || key === "EXPO_NO_CLIENT_ENV_VARS")
  .sort()
  .map(key => [key, process.env[key]]);
const variant = createHash("sha256").update(JSON.stringify(publicBuildInputs)).digest("hex");
config.cacheVersion = `${config.cacheVersion ?? ""}:pocket-ai:${variant}`;

module.exports = withNativeWind(config, { input: "./global.css" });
