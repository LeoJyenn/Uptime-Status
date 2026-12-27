// Run from the repository root: node test/helpers/build.mjs test/bark/unified.test.ts --run
import assert from 'node:assert/strict';
import { barkPayload, validBarkOptions } from '../../backends/worker/src/lib/notification/bark';
import { buildMessage, renderAlert, type NotifyEvent } from '../../backends/worker/src/lib/notification/message';
import { notificationLanguages } from '../../shared/notification-language';
import words from '../../backends/go/internal/polaris/alert-copy.json';

const base: NotifyEvent = { monitorName: '主站', monitorId: 'm:01', monitorTarget: 'https://example.com', monitorType: 'http',
  status: 0, prevStatus: 1, at: 1798732862, message: 'HTTP 503' };
const ok = { status: 1, prevStatus: 0, message: '', durationSec: 392 } as const;
const agent = { monitorType: 'agent', barkAgentId: 'a', location: 'Strasbourg, FR', monitorName: 'Box' };
const ai = { monitorType: 'ai', aiModelId: 'model', aiChannelId: 'channel', aiChannelName: 'West' };
const examples: Partial<NotifyEvent>[] = [
  { latencyMs: 315 }, { ...ok, statusCode: 200, latencyMs: 127.6 }, { status: 2, message: 'SSL: test · expires 2027-01-02 · 1 days left' },
  { ...agent, latencyMs: 51.5 }, { ...agent, ...ok, durationSec: 61 },
  { ...agent, status: 2, eventKey: 'resource:cpu:entry', resourceValue: 96.8, resourceThreshold: 90 },
  { ...agent, status: 2, prevStatus: 2, eventKey: 'resource:memory:recovery', durationSec: 3662, message: 'memory recovered to 45.0' },
  { ...ai, message: 'invalid_response', statusCode: 200 }, { ...ai, ...ok, latencyMs: 1260, statusCode: 200, durationSec: 1396 },
  { isTest: true }, { ...agent, eventKind: 'agent_resource', eventKey: 'billing:2027-01-03:entry', status: 2 },
  { ...agent, eventKind: 'agent_resource', eventKey: 'traffic:1', message: 'Traffic usage 98.2%', status: 2 },
  { ...ok, durationSec: 90063, eventKind: 'subscription_sync', subscriptionLastSuccessAt: 1798732742, subscriptionAffectedItems: 3 },
  { eventKind: 'subscription_sync', subscriptionAffectedItems: 0 }, { ...ok, durationSec: -1 },
  { ...ai, statusCode: 429, message: 'rate_limit' }, { ...ai, statusCode: 403, message: 'permission_denied' },
  { message: 'timeout' }, { message: 'network' }, { ...ai, message: 'quota_exhausted' },
  { status: 2, message: '', latencyMs: 0 }, { status: 1, prevStatus: undefined, message: '' },
  { ...ok, monitorType: 'subscription_model', subscriptionId: 's' }, { ...agent, status: 2, eventKey: 'repeat' },
  { monitorName: 'https://example.invalid/?token=private', message: 'private body' },
];
const samples = [];
for (const language of notificationLanguages) {
  assert.deepEqual(Object.keys(words[language]).sort(), Object.keys(words['en-US']).sort());
  const config = { language, panel_origin: 'https://panel.example/', style: 'classic', show_duration: 'false' };
  for (const fields of examples) {
    const event = { ...base, ...fields };
    const { title, body } = renderAlert(event, language);
    assert.equal(buildMessage(event, language), title + '\n' + body);
    assert.ok(body.endsWith('01-01 00:01:02') && !body.includes('\n\n') && !body.includes(title));
    assert.doesNotMatch(title + body, /private|undefined|null|NaN|https?:/);
    const payload = barkPayload(config, event);
    assert.deepEqual([payload.title, payload.body], [title, body]);
    samples.push({ event, config, payload });
  }
}
const cn = samples.filter(s => s.config.language === 'zh-CN').map(s => s.payload);
assert.equal(cn[0].title, '🔴 主站 · 服务异常');
assert.equal(cn[0].url, 'https://panel.example/admin?monitor=m%3A01');
assert.match(cn[1].body, /HTTP 200\n响应耗时 128 ms · .*6分32秒/);
assert.equal(cn[2].level, 'timeSensitive');
assert.equal(cn[2].sound, 'bell');
assert.equal(cn[3].url, 'https://panel.example/admin/agents/a');
assert.doesNotMatch(cn[3].body, /ms|HTTP/);
assert.match(cn[5].body, /96\.8% ≥ 90%/);
assert.match(cn[6].title, /^🟢/);
assert.equal(cn[6].sound, 'chime');
assert.match(cn[7].body, /响应异常/);
assert.equal(cn[8].url, 'https://panel.example/admin/ai/channel?model=model');
assert.equal(cn[9].url, undefined);
assert.equal(cn[9].level, 'active');
assert.equal(cn[9].sound, undefined);
assert.match(cn[10].body, /2027-01-03/);
assert.equal(cn[12].url, undefined);
assert.equal(cn[14].body, '01-01 00:01:02');
assert.equal(cn[22].url, undefined);
for (const panel_origin of ['http://site', 'https://site/path', 'https://user@site', 'https://site?token=redacted', 'https://site:99999']) {
  assert.equal(validBarkOptions({ panel_origin }), false);
  assert.equal(barkPayload({ panel_origin }, base).url, undefined);
}
const manual = barkPayload({ group: 'Custom', icon: 'https://example.com/logo.png', fault_level: 'passive' }, base);
assert.equal(manual.group, 'Custom');
assert.equal(manual.icon, 'https://example.com/logo.png');
assert.equal(manual.sound, undefined);
assert.equal(barkPayload({ auto_group: 'false' }, base).group, undefined);
assert.equal(validBarkOptions({ fault_sound: 'unsupported' }), false);
console.log('PASS', samples.length, 'localized messages, reliable timing, Bark settings and destinations');
