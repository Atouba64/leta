// Metro config for the Leta native app.
// packages/core (pure ESM, zero dependencies) is consumed live from the monorepo as `@leta/core`.
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const coreDir = path.resolve(projectRoot, '../packages/core');

const config = getDefaultConfig(projectRoot);

// Metro only serves files from projectRoot + watchFolders.
config.watchFolders = [...(config.watchFolders ?? []), coreDir];
// Resolve "@leta/core" and "@leta/core/<file>.js" (through core's package.json "exports").
config.resolver.extraNodeModules = { ...(config.resolver.extraNodeModules ?? {}), '@leta/core': coreDir };
// Anything imported from inside packages/core resolves against this app's node_modules only.
config.resolver.nodeModulesPaths = [path.join(projectRoot, 'node_modules')];
// inlineRequires: the 175 KB core registry is evaluated lazily, on first use.
config.transformer.getTransformOptions = async () => ({
  transform: { experimentalImportSupport: false, inlineRequires: true },
});

module.exports = config;
