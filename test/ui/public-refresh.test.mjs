import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

// Invoke the real hook and channel handlers. Advance wall time without real waits.
function mount(path, inject = {}) {
  const refs = [], pending = [];
  let index, writes = 0, now = 0;
  const memo = (fn, deps) => {
    const i = index++;
    if (!refs[i] || !deps || deps.some((v, n) => refs[i].deps[n] !== v)) {
      refs[i] = { value: fn(refs[i]?.value), deps };
    }
    return refs[i].value;
  };
  const react = {
    useRef: current => memo(() => ({ current }), []), useMemo: memo, useCallback: (f,d) => memo(() => f,d),
    useState(initial) {
      const slot = memo(() => ({ v: typeof initial === 'function' ? initial() : initial }), []);
      return [slot.v, v => { writes++; slot.v = typeof v === 'function' ? v(slot.v) : v; }];
    },
    useEffect(fn, deps) {
      memo(last => {
        const effect = {};
        pending.push(() => { last?.cleanup?.(); effect.cleanup = fn(); });
        return effect;
      }, deps);
    },
    memo: f => f, useId: () => 'group', createElement: (type, props, ...children) => ({ type, props, children }),
  };
  const timers = new Set();
  const window = Object.assign(new EventTarget(), {
    setInterval: f => { timers.add(f); return f; }, clearInterval: f => timers.delete(f),
  });
  const document = new EventTarget(), navigator = { onLine: true }, saved = new Map();
  const events = [];
  const mocks = {
    react, 'use-intl': { useTranslations: () => k => k }, clsx: (...v) => v.join(' '),
    '@/api/useApiErrorMessage': { useApiErrorMessage: () => String },
    '@/components/ui/ToastHost': new Proxy({}, { get: (_, k) => () => events.push(k) }), ...inject,
  };
  const source = readFileSync(`frontend/src/components/status-page/${path}`, 'utf8');
  const code = transformSync(source, { loader: 'tsx', format: 'cjs', jsx: 'transform' }).code;
  const mod = { exports: {} };
  Function('require', 'module', 'exports', 'React', 'window', 'document', 'navigator', 'Date', 'localStorage', code)(
    id => mocks[id] ?? {}, mod, mod.exports, react, window, document, navigator, { now: () => now },
    { getItem: key => saved.get(key), setItem: (k,v) => saved.set(k,v) });
  return { window, document, navigator, saved, timers, events, get writes() { return writes; },
    render(fn) { index = 0; const result = fn(mod.exports); pending.splice(0).forEach(f => f()); return result; },
    step(ms) { now += ms; [...timers].forEach(f => f()); },
  };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('clock isolates ticks, honors paused/busy, locks requests and refreshes on return', async () => {
  const f = mount('useRefreshTimer.ts');
  const calls = [];
  let done;
  const render = opts => f.render(({ useRefreshTimer }) => useRefreshTimer(manual => {
    calls.push(manual); return new Promise(resolve => { done = resolve; });
  }, 60000, null, opts));
  let timer = render({ initiallyPaused: true });
  f.step(61000); assert.equal(calls.length, 0);
  timer.togglePause(); timer = render({ busy: true });
  timer.refresh(); f.step(61000); assert.equal(calls.length, 0);
  timer = render(); let ticks = 0;
  const off = timer.clock.subscribe(() => ticks++);
  const before = f.writes;
  for (let i = 0; i < 10; i++) f.step(1000);
  assert.equal(f.writes, before); assert.equal(ticks, 10); assert.equal(timer.clock.snapshot(), 50000);
  f.step(50000); timer.refresh(); f.step(60000);
  assert.deepEqual(calls, [false]); done(); await flush();
  assert.equal(timer.clock.snapshot(), 60000); off();
  f.document.hidden = true; f.document.dispatchEvent(new Event('visibilitychange'));
  f.step(60000); assert.equal(calls.length, 1);
  f.navigator.onLine = false; f.document.hidden = false; f.document.dispatchEvent(new Event('visibilitychange'));
  f.step(60000); assert.equal(calls.length, 1);
  f.navigator.onLine = true; f.window.dispatchEvent(new Event('online'));
  assert.deepEqual(calls, [false,false]); done(); await flush();
  timer.refresh(); await flush(); assert.equal(calls[2], true); done(); await flush();
  assert.deepEqual(f.events, ['toastInfo','toastLoading','toastSuccess']);
  assert.equal(render({paused: true}).paused, true); assert.equal(f.timers.size, 0);
});

test('filter folds are temporary; a new filter opens matches and clearing restores normal folds', () => {
  const f = mount('AiModels.tsx', {
    '@/components/context/PresentationViewContext': { usePresentationView: () => ({}) },
    '@/components/ai/status': { aiLiveTone: () => 'up' },
  });
  const channel = { id: 'a', name: 'Demo' }, models = [{ id: '1', channel }];
  function draw(filterKey) {
    const row = f.render(({ AiModels }) => {
      const parent = AiModels({ models, error: false, filterKey });
      const group = parent.children.at(-1).children.flat()[0];
      return group.type(group.props);
    });
    const button = row.children[0].children[0];
    assert.equal(row.children[1].children[0].props.open, button.props['aria-expanded']);
    return button.props;
  }
  const open = key => draw(key)['aria-expanded'];
  assert.equal(open(null), false); assert.equal(open('abc'), true);
  draw('abc').onClick(); assert.equal(open('abc'), false); assert.equal(open('abc'), false);
  assert.equal(f.saved.size, 0); assert.equal(open('xyz'), true); assert.equal(open(null), false);
  draw(null).onClick(); assert.equal(open(null), true);
  draw('abc').onClick(); assert.equal(open('abc'), false); assert.equal(open(null), true);
  assert.deepEqual([...f.saved.values()], ['["a"]']);
});
