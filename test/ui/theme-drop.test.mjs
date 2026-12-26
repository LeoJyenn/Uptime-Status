// No package management code should ship in the admin theme screen.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { transformSync } from 'esbuild';

const dir = 'frontend/src/admin/themes';
const files = readdirSync(dir).filter(file => /\.tsx?$/.test(file));
const source = files.map(file => {
  const code = readFileSync(`${dir}/${file}`, 'utf8');
  transformSync(code, { loader: 'tsx', sourcefile: file });
  return code;
}).join('\n');
assert.doesNotMatch(source, /ThemeStore|storageReady|installationAvailable|useBackendCapabilities|themesApi\.(?:install|upload|remove|list|updateCheck)|application\/zip|type="file"|update-check|\/api\/themes\/(?:install|store)/);
assert.equal(source.match(/\/api\/themes\//g)?.length, 1);
assert.ok(source.includes('/preview?'));
for (const control of ['builtinThemeOptions', 'ThemeColorOption', 'LayoutBlocksPanel', 'headCode', 'contentHtml', 'savePanelLayout', 'BuiltinPreview']) {
  assert.ok(source.includes(control), `missing ${control}`);
}
const localeDir = 'frontend/src/locales/admin';
const locales = readdirSync(localeDir).filter(name => name.endsWith('.json'));
assert.equal(locales.length, 9);
for (const locale of locales) {
  const { themes } = JSON.parse(readFileSync(`${localeDir}/${locale}`, 'utf8'));
  assert.equal(themes.store, undefined);
  assert.equal(themes.studio.installTheme, undefined);
  assert.equal(themes.studio.uploadTheme, undefined);
  assert.match(themes.restoreConfirm, /\{page\}/);
  assert.ok(themes.exportSettings);
  for (const key of ['accent', 'width', 'radius']) assert.ok(themes.builtinOptions[key]);
  for (const [, key] of source.matchAll(/\bt\('([a-zA-Z.]+)'/g)) {
    assert.ok(key.split('.').reduce((value, part) => value?.[part], themes), `${locale}: missing themes.${key}`);
  }
}
console.log('PASS built-in editor, no package management, nine admin catalogs');
