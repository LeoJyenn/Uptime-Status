import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSync } from 'esbuild';

// Drive the actual DOM handlers with a small hooks fixture; no browser package.
// 轻量 hooks 夹具直接调用组件事件，不增加浏览器依赖。
const bundle = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { AiRail } from './frontend/src/components/ai/AiRail';
    export { HeartbeatRail } from './frontend/src/components/status-page/HeartbeatRail';` },
  bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  tsconfig: 'frontend/tsconfig.json', external: ['react', 'react-dom', 'use-intl'],
});
const jsx = (type, props) => ({ type, props });
const text = node => Array.isArray(node) ? node.map(text).join('')
  : typeof node === 'object' ? (node ? text(node.props.children) : '') : String(node ?? '');

function fixture(name, data, { top = 20, linked = true, width = 320 } = {}) {
  globalThis.document = { body: {} };
  globalThis.window = Object.assign(new EventTarget(), {
    visualViewport: Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, width, height: 600 }),
  });
  let reads = 0, cursor, tree, captured;
  const attrs = new Map([['aria-describedby', 'existing']]);
  const link = Object.assign(new EventTarget(), {
    matches: () => true,
    setAttribute: (key, value) => attrs.set(key, value), getAttribute: key => attrs.get(key), removeAttribute: key => attrs.delete(key),
  });
  const rail = Object.assign(new EventTarget(), link, {
    closest: () => linked ? link : null,
    getBoundingClientRect() { reads++; return { left: 0, width, top, bottom: top + 24 }; },
    setPointerCapture(id) { captured = id; },
  });
  const slots = [], effects = [];
  function memo(fn, deps) {
    const i = cursor++;
    if (!slots[i] || deps.some((d, n) => d !== slots[i].deps[n])) {
      slots[i] = { deps, value: fn(slots[i]?.value) };
    }
    return slots[i].value;
  }
  const modules = {
    react: {
      useId: () => 'tip', useMemo: memo, useRef: value => memo(() => ({ current: value }), []),
      useState(value) {
        const state = memo(() => ({ value }), []);
        return [state.value, next => { state.value = typeof next === 'function' ? next(state.value) : next; }];
      },
      useEffect(fn, deps) {
        memo(previous => {
          const effect = {};
          effects.push(() => { previous?.cleanup?.(); effect.cleanup = fn(); });
          return effect;
        }, deps);
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-dom': { createPortal: node => node },
    'use-intl': { useFormatter: () => ({ dateTime: date => date.toISOString() }), useTranslations: () => (key, args) => key + (args?.value ?? '') },
  };
  const module = { exports: {} };
  Function('module', 'require', bundle.outputFiles[0].text)(module, id => modules[id]);
  const wrapper = module.exports[name](data);
  function render() {
    cursor = 0;
    tree = wrapper.type(wrapper.props).props;
    tree.ref.current = rail;
    effects.splice(0).forEach(fn => fn());
    return tree.children[1];
  }
  render();
  return {
    rail, attrs, get props() { return tree; }, get captured() { return captured; }, get reads() { return reads; },
    pointer(action, clientX, pointerType = 'touch') {
      tree[`onPointer${action}`]({ pointerType, currentTarget: rail, pointerId: 7, isPrimary: true, clientX });
      return render();
    },
    dispatch(type, key, target = linked ? link : rail) {
      target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { key }));
      return render();
    },
    lost() { tree.onLostPointerCapture({ pointerId: 7 }); return render(); },
  };
}

const beats = [{ time: 'unknown', status: 4, msg: 'retry', ping: null }, { time: '2026-05-01T12:00Z', status: 1, ping: 7.5 }];
const checks = [
  { checkedAt: 1, outcome: 'ok', latencyMs: 10, statusCode: 200, ttftMs: 3, tps: 9.21 },
  { checkedAt: 2, outcome: 'timeout', latencyMs: 80, statusCode: 504 },
];

test('touch captures the row, ignores drift, releases and does not follow a detail link', () => {
  const f = fixture('AiRail', { checks, max: 2 });
  assert.equal(f.props.style.touchAction, 'pan-y pinch-zoom');
  const first = f.pointer('Down', 0);
  assert.equal(f.captured, 7);
  assert.match(text(first), /HTTP 200.*outcomes.ok.*metricTtft3 · metricTps9.2/);
  assert.equal(first.props.style.left, 10);
  assert.equal(first.props.style.top, 54);
  assert.equal(first.props.style.transform, undefined);
  assert.equal(f.pointer('Leave', 50).props.id, first.props.id);
  const last = f.pointer('Move', 350);
  assert.equal(f.reads, 1);
  assert.equal(last.props.style.left, 70);
  assert.match(text(last), /HTTP 504.*outcomes.timeout.*80ms/);
  assert.equal(f.pointer('Up', 300), null);
  assert.equal(f.pointer('Move', 150), null);
  const click = Object.assign(new Event('click', { cancelable: true }), { detail: 1 });
  f.props.onClick(click);
  assert.equal(click.defaultPrevented, true);
  f.pointer('Down', 0);
  assert.equal(f.pointer('Cancel', 0), null);
  f.pointer('Down', 0);
  assert.equal(f.lost(), null);
});

test('mouse skips padding; narrow bottom viewport flips above, scroll dismisses', () => {
  const f = fixture('HeartbeatRail', { beats, max: 4 }, { width: 190, top: 550 });
  assert.equal(f.pointer('Move', 1, 'mouse'), null);
  const tip = f.pointer('Move', 100, 'mouse');
  assert.match(text(tip), /unknown.*node.pending.*retry/);
  assert.doesNotMatch(text(tip), /ms/);
  assert.equal(tip.props.style.width, 170);
  assert.equal(tip.props.style.transform, 'translateY(-100%)');
  assert.equal(tip.props.style.top, 540);
  assert.equal(f.pointer('Leave', 20, 'mouse'), null);
  assert.match(text(f.pointer('Move', 189, 'mouse')), /node.online8ms/);
  assert.equal(f.dispatch('scroll', null, window), null);
});

test('link and standalone keyboard focus inspect real samples, preserving existing hints', () => {
  for (const linked of [true, false]) {
    const f = fixture('HeartbeatRail', { beats, max: 30 }, { linked });
    assert.equal(f.rail.tabIndex, linked ? undefined : 0);
    assert.match(text(f.dispatch('focus')), /node.online/);
    assert.equal(f.attrs.get('aria-describedby'), 'existing tip');
    assert.match(text(f.dispatch('keydown', 'ArrowLeft')), /node.pending/);
    assert.match(text(f.dispatch('keydown', 'ArrowLeft')), /node.pending/);
    assert.match(text(f.dispatch('keydown', 'End')), /node.online/);
    assert.match(text(f.dispatch('keydown', 'Home')), /node.pending/);
    assert.equal(f.dispatch('keydown', 'Escape', window), null);
    assert.equal(f.attrs.get('aria-describedby'), 'existing');
    assert.match(text(f.dispatch('keydown', 'ArrowRight')), /node.online/);
    assert.equal(f.dispatch('blur'), null);
  }
});

test('one cached SVG path per colour, no per-sample animations, latest window only', () => {
  const f = fixture('AiRail', { checks: Array(40).fill(checks).flat(), max: 60 });
  const paths = () => f.props.children[0].props.children[0].props.children;
  const initial = paths();
  assert.equal(initial.length, 2);
  assert.equal(initial.map(path => path.props.d).join('').match(/M/g).length, 60);
  f.pointer('Down', 10);
  f.pointer('Move', 100);
  assert.equal(paths(), initial);
  const latest = fixture('AiRail', { checks, max: 1 });
  assert.match(text(latest.pointer('Down', 0)), /HTTP 504/);
  const empty = fixture('AiRail', { checks: undefined }, { linked: false });
  assert.equal(empty.rail.tabIndex, undefined);
  assert.equal(empty.pointer('Down', 150), null);
});
