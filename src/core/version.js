// Single source of truth for the X-SDK-Version header. __SDK_VERSION__ is
// injected at build time by webpack's DefinePlugin from package.json, so the
// dist bundles always report the real release. The typeof guard keeps raw
// src/ imports (the "module" entry, bundled by the host app without our
// define) from throwing; bump the fallback alongside package.json on release.
export const SDK_VERSION =
  typeof __SDK_VERSION__ !== 'undefined' ? __SDK_VERSION__ : '1.5.0';
