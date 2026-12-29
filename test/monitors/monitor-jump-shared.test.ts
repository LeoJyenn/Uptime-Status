import assert from 'node:assert/strict';
import cases from '../../shared/monitor-jump-cases.json';
import { monitorJumpUrl, monitorJumpVisibility } from '../../shared/monitor-jump';

for (const [target, allowed] of cases) {
  assert.equal(monitorJumpUrl(target), allowed ? target : null, JSON.stringify(target));
}
for (const value of [undefined, null, '', 'private', 'PUBLIC', 'all', 1, true, {}, []]) {
  assert.equal(monitorJumpVisibility(value), 'private');
}
assert.equal(monitorJumpVisibility('public'), 'public');
console.log(`monitor jump shared: ${cases.length} URL cases and 12 visibility cases passed`);
