// Exercise the real panel, form and JSON requests using small hook and UI stubs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as tick } from 'node:timers/promises';
import { transformSync } from 'esbuild';

const browser = { location: { origin: 'https://panel.example:9443' } };
const modules = {};
function load(file, extra = '') {
  const module = {};
  const source = readFileSync(file, 'utf8') + extra;
  const { code } = transformSync(source, { loader: 'tsx', format: 'cjs', jsx: 'automatic' });
  Function('module', 'require', 'window', code)(module, id => modules[id] ?? {}, browser);
  return module.exports;
}

const dir = 'frontend/src/admin/notifications/';
const languages = load('shared/notification-language.ts');
const { ApiError, apiErrorMessageKey } = load('frontend/src/api/errors.ts');
const catalogs = languages.notificationLanguages.map(locale => JSON.parse(readFileSync(`frontend/src/locales/admin/${locale}.json`, 'utf8')));
const error = new ApiError('bark_options_invalid', 400);
assert.equal(apiErrorMessageKey(error), 'admin.notify.error.bark_options_invalid');
const barkKeys = new Set();
for (const admin of catalogs) assert.ok(admin.notify.error.bark_options_invalid.trim());

let cursor = 0;
const hooks = [], effects = [];
function useState(initial) {
  const i = cursor++;
  if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial;
  return [hooks[i], value => { hooks[i] = typeof value === 'function' ? value(hooks[i]) : value; }];
}
function useEffect(fn, deps) {
  const i = cursor++;
  if (!hooks[i] || deps.some((v, j) => hooks[i][j] !== v)) effects.push(fn);
  hooks[i] = deps;
}
const jsx = (type, props) => ({ type, props });
const ui = new Proxy({}, { get: (_, key) => key });
const requests = [];
let saved, rejectSave = false;
async function requestJson(path, options) {
  if (!options) return { channels: path.endsWith('/stats') ? {} : saved ? [saved] : [] };
  const body = options.body && JSON.parse(options.body);
  requests.push([options.method, path, body]);
  if (rejectSave) throw error;
  if (body) saved = { id: 'bark-1', ...body };
  return { ok: true, id: saved.id };
}
Object.assign(modules, {
  react: { useState, useEffect, useRef: value => useState({ current: value })[0], useMemo: fn => fn(), useCallback: fn => useState(() => fn)[0] },
  'react/jsx-runtime': { jsx, jsxs: jsx },
  '@heroui/react': ui, '@/components/ui/MotionOverlays': ui, clsx: () => '',
  'use-intl': { useTranslations: ns => key => {
    if (ns === 'admin.notify.bark') {
      barkKeys.add(key);
      for (const admin of catalogs) assert.ok(admin.notify.bark[key]?.trim(), key);
    }
    return key;
  } },
  '@/api/useApiErrorMessage': { useApiErrorMessage: () => apiErrorMessageKey },
  '@/lib/useMotionList': { useMotionList() {} }, '../../hooks/useTimeAgo': { useTimeAgo() {} },
  '@/components/ui/ToastHost': { toast: { success() {}, error: assert.fail } },
  '@/i18n/config': { locales: [] }, '@/i18n/IntlProvider': { useLocale: () => ({ locale: 'zh-CN' }) },
  '../../../../shared/notification-language': languages,
  '../groups/api': { groupsApi: { listGroups: async () => ({ groups: [] }) } },
  '../monitors/api': { monitorsApi: { listMonitors: async () => ({ monitors: [] }) } },
  '../../api/client': { requestJson }, './providers': load(dir + 'providers.ts'),
});
modules['@/admin/notifications/api'] = load(dir + 'api.ts');
modules['./BarkSettings'] = load(dir + 'BarkSettings.tsx');
const { NotificationsPanel, ChannelForm, ChannelRow } = load(dir + 'NotificationsPanel.tsx', '\nexport { ChannelForm, ChannelRow };');
function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node?.props) return [];
  if ([ChannelForm, ChannelRow, modules['./BarkSettings'].BarkSettings].includes(node.type)) return nodes(node.type(node.props));
  return [node, ...nodes(node.props.children), ...nodes(node.props.action)];
}
function render() {
  cursor = 0;
  const tree = nodes(NotificationsPanel({ header: 'toolbar' }));
  if (!effects.length) return tree;
  effects.splice(0).forEach(fn => fn());
  return render();
}
const byType = type => render().find(n => n.type === type)?.props;
const field = label => render().find(n => n.props.label === label)?.props;
const toggle = key => render().find(n => n.type === 'Switch' && n.props.children === key)?.props;
const button = key => render().find(n => ['button', 'Button'].includes(n.type) &&
  (n.props['aria-label'] === key || [n.props.children].flat().includes(key)))?.props;
const select = (name, value) => field(name).onChange({ target: { value } });
async function save() {
  assert.equal(button('action.save').isDisabled, false);
  button('action.save').onPress();
  await tick();
  return requests.at(-1);
}

// Gallery creation: the destination is visible even with the disclosure closed.
render();
await tick();
button('notify.typeBark').onClick();
assert.ok(byType('details') && !byType('details').open);
assert.ok(JSON.stringify(byType('summary')).includes(browser.location.origin));
assert.equal(field('panel_origin').value, browser.location.origin);
assert.equal(toggle('openDetails').isSelected, true);
field('notify.name').onValueChange('Bark');
assert.equal(button('action.save').isDisabled, true);
assert.equal(field('notify.barkDeviceKey').type, 'password');
field('notify.barkDeviceKey').onValueChange('fixture-key');
const defaults = {
  server: 'https://api.day.app', device_key: 'fixture-key', language: 'zh-CN',
  fault_level: 'critical', fault_sound: 'healthnotification', recovery_level: 'active', recovery_sound: 'chime',
  auto_group: 'true',
};
const advanced = nodes(byType('details').children);
assert.deepEqual(advanced.filter(n => n.type === 'Select').map(n => n.props.label),
  ['fault_level', 'fault_sound', 'recovery_level', 'recovery_sound']);
assert.deepEqual(advanced.filter(n => n.type === 'Switch').map(n => n.props.children), ['auto_group', 'openDetails']);
const created = await save();
assert.deepEqual(created.slice(0, 2), ['POST', '/api/notifications']);
assert.deepEqual(created[2].config, { ...defaults, panel_origin: browser.location.origin });
button('notify.sendTest').onPress();
await tick();
assert.deepEqual(requests.at(-1), ['POST', '/api/notifications/bark-1/test', undefined]);

// Legacy edit: no opt-in, a fixed group wins, and scope and masked values survive.
const existing = { server: 'https://push.example', device_key: '********', language: 'ja-JP', group: 'ops', icon: 'https://example.org/icon.png' };
saved.config = { ...existing, retired_option: 'unused' };
saved.group_ids = ['group-1'];
button('action.edit').onPress();
for (const name of ['fault_level', 'fault_sound', 'recovery_level', 'recovery_sound']) {
  assert.deepEqual(field(name).selectedKeys, [defaults[name]]);
}
assert.equal(toggle('openDetails').isSelected, false);
assert.equal(field('panel_origin'), undefined);
assert.deepEqual((await save())[2].config, { ...defaults, ...existing });
button('action.edit').onPress();
assert.equal(toggle('auto_group').isDisabled, true);
assert.equal(toggle('auto_group').isSelected, false);
field('notify.barkGroup').onValueChange('');
assert.equal(toggle('auto_group').isSelected, true);
toggle('auto_group').onValueChange(false);
const overrides = { fault_level: 'timeSensitive', fault_sound: 'bell', recovery_level: 'passive', recovery_sound: 'default' };
for (const [name, value] of Object.entries(overrides)) select(name, value);
toggle('openDetails').onValueChange(true);
const before = requests.length;
for (const invalid of ['http://panel', 'https://', 'https://a/path', 'https://a/a/..', 'https://a?', 'https://a#',
  'https://a?q=1', 'https://a/#x', 'https://a:b@host', 'https://@host', 'https://a:99999', 'https://a\\path']) {
  field('panel_origin').onValueChange(invalid);
  assert.equal(field('panel_origin').isInvalid, true, invalid);
  assert.equal(button('action.save').isDisabled, true, invalid);
  button('action.save').onPress();
}
assert.equal(requests.length, before);
field('panel_origin').onValueChange(' https://other.example:8443/ ');
rejectSave = true;
await save();
assert.ok(render().some(n => n.props.children === 'admin.notify.error.bark_options_invalid'));
rejectSave = false;
const updated = await save();
assert.deepEqual(updated.slice(0, 2), ['PUT', '/api/notifications/bark-1']);
assert.deepEqual(updated[2].group_ids, ['group-1']);
assert.deepEqual(updated[2].config, {
  ...defaults, ...existing, ...overrides, group: '', auto_group: 'false', panel_origin: 'https://other.example:8443',
});
button('action.edit').onPress();
assert.equal(toggle('auto_group').isSelected, false);
assert.equal(field('panel_origin').value, 'https://other.example:8443');
for (const [name, value] of Object.entries(overrides)) assert.deepEqual(field(name).selectedKeys, [value]);
toggle('openDetails').onValueChange(false);
assert.equal(field('panel_origin'), undefined);
assert.ok(!('panel_origin' in (await save())[2].config));

// A key-only channel predates language and all advanced settings.
saved.config = { device_key: '********' };
button('action.edit').onPress();
assert.deepEqual((await save())[2].config, {
  ...defaults, device_key: '********', language: languages.defaultNotificationLanguage,
});

// Provider picker: never infer HTTP links or carry provider-specific values across switches.
browser.location.origin = 'http://localhost:8080';
button('notify.add').onPress();
select('notify.type', 'bark');
assert.equal(toggle('auto_group').isSelected, true);
assert.equal(toggle('openDetails').isSelected, false);
toggle('openDetails').onValueChange(true);
assert.equal(field('panel_origin').value, '');
field('notify.barkDeviceKey').onValueChange('fixture-key');
field('notify.name').onValueChange('Second');
assert.deepEqual((await save())[2].config, defaults);
browser.location.origin = 'https://panel.example';
button('action.edit').onPress();
assert.equal(toggle('openDetails').isSelected, false, 'editing an existing channel never opts in');
button('action.cancel').onPress();
button('notify.add').onPress();
select('notify.type', 'bark');
assert.equal(field('panel_origin').value, browser.location.origin);
field('notify.name').onValueChange('Third');
field('notify.barkDeviceKey').onValueChange('fixture-key');
select('notify.type', 'telegram');
assert.equal(byType('details'), undefined);
field('notify.botToken').onValueChange('example');
field('notify.chatId').onValueChange('1');
assert.deepEqual((await save())[2].config, { bot_token: 'example', chat_id: '1', language: 'zh-CN' });
for (const admin of catalogs) assert.deepEqual(new Set(Object.keys(admin.notify.bark)), barkKeys);
console.log(`Bark UI: creation, legacy defaults, validation, round-trip, test delivery, ${catalogs.length} locales and provider isolation passed`);
