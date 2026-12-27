import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transformSync } from 'esbuild';

const source = readFileSync('frontend/src/components/ui/MachineSearch.tsx', 'utf8');
const { code } = transformSync(source, { loader: 'tsx', format: 'cjs' });

// Exercise the real input handlers with synchronous hook slots. The router may
// return a committed query later, independently of the next keystroke.
function fixture(query = '') {
  const slots = [], commits = [], resetRef = { current: null };
  let cursor;
  const hooks = {
    useState(initial) {
      const i = cursor++;
      return [slots[i] ??= initial, value => { slots[i] = value; }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useLayoutEffect(fn, [value]) {
      const i = cursor++;
      if (value !== slots[i]) { slots[i] = value; fn(); }
    },
    useImperativeHandle(ref, create) { ref.current = create(); },
  };
  const module = { exports: {} };
  Function('module', 'require', code)(module, () => hooks);
  function render() {
    cursor = 0;
    return module.exports.MachineSearch({ query, resetRef, onCommit: value => commits.push(value), children: (input, clear) => ({ ...input, clear }) });
  }
  return {
    commits, render,
    sync(value) { query = value; render(); },
    reset() { resetRef.current(); this.sync(''); },
    input(value, isComposing = false) { render().onChange({ currentTarget: { value }, nativeEvent: { isComposing } }); },
    end(value) { render().onCompositionEnd({ currentTarget: { value }, data: 'not the full value' }); },
  };
}

test('pinyin stays local across refresh, selection commits the entire text once', () => {
  const f = fixture('cn-');
  f.render().onCompositionStart();
  f.input('cn-shang', true);
  f.sync('cn-');
  assert.equal(f.render().value, 'cn-shang');
  f.input('cn-shang hai');
  f.input('cn-上海', true);
  assert.deepEqual(f.commits, []);
  let stopped = false;
  f.render().onKeyDown({ key: 'Escape', nativeEvent: {}, stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);
  f.end('cn-上海');
  f.input('cn-上海');
  assert.deepEqual(f.commits, ['cn-上海']);
  f.sync('cn-上海');
  f.render().onCompositionStart();
  f.input('cn-上海shi');
  f.end('cn-上海市');
  assert.deepEqual(f.commits, ['cn-上海', 'cn-上海市']);
});

test('clearing a draft or all filters ignores late compositionend and restores normal input', () => {
  for (const all of [false, true]) {
    const f = fixture('北京');
    f.render().onCompositionStart();
    f.input('北京ji', true);
    if (all) f.reset();
    else f.render().clear();
    f.end('北京机');
    assert.equal(f.render().value, '');
    f.input('vps');
    f.input('');
    assert.deepEqual(f.commits, all ? ['vps', ''] : ['', 'vps', '']);
  }
});

test('native-only composition, cancellation and history changes', () => {
  const f = fixture();
  f.input('guang', true);
  assert.deepEqual(f.commits, []);
  f.input('广州');
  f.sync('广州');
  f.render().onCompositionStart();
  f.input('广州s', true);
  f.end('广州');
  assert.deepEqual(f.commits, ['广州']);
  f.sync('杭州');
  assert.equal(f.render().value, '杭州');
});
