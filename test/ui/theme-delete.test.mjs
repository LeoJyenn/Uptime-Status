// Legacy pages may be inspected or restored, but never silently detached.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

const source = file => readFileSync(`frontend/src/admin/themes/${file}.tsx`, 'utf8');
const transform = text => transformSync(text, { loader: 'tsx', format: 'cjs', jsx: 'transform' }).code;
const targets = source('ThemeEditor').split('export function editableTargets')[1].split('\n}')[0];
const editableTargets = Function(transform(`function editableTargets${targets}\n}`) + ';return editableTargets;')();
const legacy = {
  theme: { short: 'old', theme: 'one', version: '1.0.0:r1' },
  themeOptions: { external: true, pageLayout: { list: { blocks: [] } } },
  headCode: '<style>p{color:red}</style>', contentHtml: '<p>hello</p>',
};
const config = { agentEnabled: true, aiEnabled: false, pages: {
  monitor: legacy, agent: { theme: null, themeOptions: { radius: 12 } }, ai: legacy,
} };
const state = [], effects = [], events = [];
let revision = 'one';
let index = 0, writes = 0, current = structuredClone(config), params = new URLSearchParams('tab=store&editor=monitor&keep=1');
const React = {
  createElement(type, props, ...children) {
    const args = { ...props, children: children.length === 1 ? children[0] : children };
    return typeof type === 'function' ? type(args) : { type, ...args };
  },
  useRef(value) { return state[index++] ??= { current: value }; },
  useState(value) {
    const i = index++;
    return [state[i] ??= value, next => { state[i] = next; }];
  },
  useEffect(fn) { effects.push(fn); },
};
const modules = {
  react: React,
  'use-intl': { useTranslations: () => key => key },
  'react-router': { useNavigate: () => () => {}, useSearchParams: () => [params, next => { params = next; }] },
  '@/api/errors': { ApiError: Error },
  '@/api/useApiErrorMessage': { useApiErrorMessage: () => error => error.message },
  '@/components/ui/ToastHost': { toast: { success: key => events.push(key), error: key => events.push(key) } },
  './ThemeEditor': { ThemeEditor: 'editor', editableTargets },
  '../settings/presentation-api': {
    usePresentation: () => ({ data: { config, revision }, mutate: async () => {} }),
  },
  './api': {
    saveThemePage: async (base, kind, page) => {
      if (base.revision !== revision) throw new Error('presentation_conflict');
      current = structuredClone(base.config);
      current.pages[kind] = page;
      writes++;
    },
  },
};
const mod = { exports: {} };
Function('module', 'exports', 'React', 'require', transform(source('ThemesPage')))(
  mod, mod.exports, React, id => modules[id] ?? new Proxy({}, { get: (_, name) => name }),
);
const flatten = node => Array.isArray(node) ? node.flatMap(flatten) : !node || typeof node !== 'object'
  ? [] : [node, ...flatten(node.children), ...flatten(node.actions)];
const render = () => {
  index = 0;
  const tree = flatten(mod.exports.ThemesPage());
  for (const run of effects.splice(0)) run();
  return tree;
};
const button = key => render().find(item => item.type === 'Button' && item.children === key);
const dialog = () => render().find(item => item.type === 'ConfirmDialog');
const settle = () => new Promise(resolve => setImmediate(resolve));
render();
assert.equal(params.toString(), 'keep=1');
assert.ok(!render().some(node => node.type === 'editor'));
assert.deepEqual(editableTargets(config), ['agent', 'admin_monitors', 'admin_agents', 'admin_agent_detail']);
assert.equal(render().filter(n => n.children === 'studio.editCanvas').length, 1);
assert.ok(button('exportSettings'));
button('restoreBuiltIn').onPress();
dialog().onClose();
assert.equal(writes, 0);
assert.deepEqual(current, config);
button('restoreBuiltIn').onPress();
current.pages.monitor.theme.version = 'changed';
revision = 'two';
dialog().onConfirm();
await settle();
assert.equal(writes, 0);
assert.equal(events.pop(), 'presentation_conflict');
current = structuredClone(config);
button('restoreBuiltIn').onPress();
const confirm = dialog().onConfirm;
confirm(); confirm();
await settle();
assert.equal(writes, 1);
assert.deepEqual(current.pages.monitor, { theme: null, themeOptions: {} });
assert.deepEqual(current.pages.agent, config.pages.agent);
assert.deepEqual(current.pages.ai, config.pages.ai);
assert.equal(editableTargets(current)[0], 'monitor');
assert.equal(events.pop(), 'restoredToast');
assert.ok(!dialog());
params = new URLSearchParams('tab=store&editor=agent');
render();
assert.equal(render().find(item => item.type === 'editor').initialTarget, 'agent');
console.log('PASS legacy theme: URL, editor gates, cancel, conflict, one-page restore and duplicate submission');
