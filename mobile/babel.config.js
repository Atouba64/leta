// babel-preset-expo also adds the React Compiler (experiments.reactCompiler) and the worklets plugin.
// The explicit config lets Jest transform the ESM in ../packages/core (project-wide babel.config.js).
module.exports = function (api) {
  api.cache(true);
  return { presets: ['babel-preset-expo'] };
};
