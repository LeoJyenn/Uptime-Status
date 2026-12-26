// Exercise the editor's own handlers across renders with a controllable SWR source.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
const hooks = [];
let cursor, writes = 0, closed = false, reject = true;
const React = {
  useRef: current => hooks[cursor++] ??= { current },
  useState(initial) {
    const i = cursor++;
    if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial;
    return [hooks[i], v => { hooks[i] = typeof v === 'function' ? v(hooks[i]) : v; }];
  },
  useEffect() {}, useCallback: f => f, useMemo: f => f(),
  createElement: (type, props, ...children) => ({ type: type?.name || type, ...props, children }),
};
const data = { revision: 'r1', config: { agentEnabled: true, pages: { monitor: { theme: null, themeOptions: {} }, agent: { theme: null } } } };
const mocks = {
  react: React, 'react-router': { useBlocker: () => ({ state: 'unblocked' }) },
  'use-intl': { useTranslations: () => key => key }, clsx: () => '',
  '@/api/errors': { ApiError: Error }, '@/api/useApiErrorMessage': { useApiErrorMessage: () => String },
  '../settings/presentation-api': { usePresentation: () => ({ data }) },
  '../ai/api': { useAiData: () => ({}) }, '../useConsoleData': { useFleet: () => ({}), useOverview: () => ({}) },
  '@/lib/page-layout': { targetViews: () => ['list'], isAdminPanelTarget: key => key.startsWith('admin'),
    normalizePageLayout: () => ({ version: 1 }), extractPageLayoutFromThemeOptions: () => null, validatePageLayout: () => true },
  '../../../../shared/builtin-theme': { builtinThemeOptions: () => [{ key: 'width' }], validateBuiltinThemeOptions: () => true },
  '../../../../shared/presentation': { utf8Length: v => v.length, HEAD_CODE_MAX_BYTES: 50, CONTENT_HTML_MAX_BYTES: 50 },
  './api': { useEditorPanels: () => ({ data: { revision: 'p1', layouts: {} } }),
    async saveThemePage(base, kind, page) {
      writes++;
      if (reject) throw new Error('network');
      assert.equal(base.revision, 'r1'); assert.equal(kind, 'monitor');
      assert.equal(page.headCode, 'a:b'); assert.equal(page.contentHtml, 'c'); assert.equal(page.themeOptions.width, 900);
    } },
};
const mod = { exports: {} };
const code = transformSync(readFileSync('frontend/src/admin/themes/ThemeEditor.tsx', 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'transform' }).code;
Function('module', 'exports', 'React', 'require', code)(mod, mod.exports, React, id => mocks[id] ?? new Proxy({}, { get: (_, name) => name }));
const flatten = n => Array.isArray(n) ? n.flatMap(flatten) : n?.children ? [n, ...flatten(n.children)] : [];
function get(type, key) {
  cursor = 0;
  return flatten(mod.exports.ThemeEditor({ initialTarget: 'monitor', onClose: () => { closed = true; } }))
    .find(n => n.type === type && (!key || n.children.includes(key) || n.label === key));
}
const press = key => get('Button', key).onPress();
const select = key => get('Select').onSelectionChange([key]);
const settle = () => new Promise(resolve => setImmediate(resolve));
get('CodeField', 'headCodeLabel').onChange('a:b');
get('CodeField', 'contentHtmlLabel').onChange('c');
get('OptionRow').onChange(900);
select('agent'); press('cancel');
assert.equal(get('CodeField', 'headCodeLabel').value, 'a:b');
select('agent'); press('saveAndSwitch'); await settle();
assert.equal(get('CodeField', 'contentHtmlLabel').value, 'c');
reject = false; select('admin_agents'); press('saveAndSwitch'); await settle();
assert.equal(writes, 2);
assert.equal(get('LayoutBlocksPanel').target, 'admin_agents');
get('LayoutBlocksPanel').onChange({ version: 1, preset: 'draft' });
press('closeSettings'); press('cancel'); assert.equal(closed, false);
select('monitor'); press('discardSettings');
get('CodeField', 'headCodeLabel').onChange('keep');
mocks['../settings/presentation-api'].usePresentation = () => ({ data: { ...data, revision: 'r2' } });
assert.equal(get('Button', 'saveSettings').isDisabled, true);
assert.equal(get('CodeField', 'headCodeLabel').value, 'keep');
press('closeSettings'); press('discardSettings'); assert.equal(closed, true);
console.log('PASS theme drafts: cancel, failed save, switch, layout discard and remote conflict');
