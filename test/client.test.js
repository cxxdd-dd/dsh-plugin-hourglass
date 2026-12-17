/**
 * Client regression tests with a tiny hooks runtime. The real client bundle
 * is evaluated in a VM; only React, timers and the Host transport are fakes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const RealDate = Date;

function snapshot(mode, isPeak) {
  const nextChangeAt = isPeak ? Date.parse('2026-12-17T10:00:00Z') : Date.parse('2026-12-17T06:00:00Z');
  return {
    version: 1,
    now: Date.parse('2026-12-17T05:30:00Z'),
    mode,
    closed: mode === 'pause' || (mode === 'auto' && isPeak),
    reason: mode === 'pause' ? 'manual-pause' : mode === 'allow' ? 'manual-allow' : isPeak ? 'peak' : 'off-peak',
    opensAt: mode === 'auto' && isPeak ? nextChangeAt : null,
    waiting: 0,
    providers: ['deepseek-account', 'deepseek-official'],
    schedule: {
      isPeak,
      band: isPeak ? 'peak' : 'valley',
      reason: isPeak ? 'afternoon' : 'lunch',
      window: isPeak ? 'afternoon' : 'lunch',
      date: '2026-12-17',
      time: '13:30:00',
      weekday: 4,
      nextChangeAt,
      calendarCovered: true,
      year: 2026,
      coveredYears: [2026, 2027],
    },
  };
}

function makeHarness(initialStatus) {
  let definition;
  let hostStatus = initialStatus;
  const calls = [];
  const listeners = new Map();
  const timers = new Map();
  let nextTimer = 1;
  const fixedNow = Date.parse('2026-12-17T05:30:00Z');
  const windowListeners = new Map();
  const documentListeners = new Map();
  function listen(map, type, fn) {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  }
  function unlisten(map, type, fn) {
    map.get(type)?.delete(fn);
  }
  function emit(map, type, event) {
    for (const fn of [...(map.get(type) ?? [])]) fn(event);
  }
  class FixedDate extends RealDate {
    constructor(...args) {
      super(...(args.length === 0 ? [fixedNow] : args));
    }

    static now() {
      return fixedNow;
    }
  }
  const window = {
    __ModuleLoader__: { load(value) { definition = value; } },
    innerWidth: 1280,
    innerHeight: 900,
    setInterval(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms, interval: true }); return id; },
    clearInterval(id) { timers.delete(id); },
    setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms, interval: false }); return id; },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(type, fn) { listen(windowListeners, type, fn); },
    removeEventListener(type, fn) { unlisten(windowListeners, type, fn); },
  };
  const document = {
    body: {},
    activeElement: null,
    addEventListener(type, fn) { listen(documentListeners, type, fn); },
    removeEventListener(type, fn) { unlisten(documentListeners, type, fn); },
  };
  vm.runInNewContext(source, { window, document, Intl, Date: FixedDate }, { filename: 'client.js' });
  assert.equal(definition.id, 'dsh-plugin-hourglass');

  const hooks = { cursor: 0, values: [], effects: [], pending: [] };
  const React = {
    createElement(type, props, ...children) {
      const renderedChildren = children.length === 0 ? undefined : children.length === 1 ? children[0] : children;
      return {
        type,
        props: { ...(props ?? {}), ...(renderedChildren === undefined ? {} : { children: renderedChildren }) },
        children: children.flat(Infinity),
      };
    },
    useState(initial) {
      const index = hooks.cursor++;
      if (!(index in hooks.values)) hooks.values[index] = typeof initial === 'function' ? initial() : initial;
      const setState = (next) => {
        const value = typeof next === 'function' ? next(hooks.values[index]) : next;
        if (!Object.is(value, hooks.values[index])) hooks.values[index] = value;
      };
      return [hooks.values[index], setState];
    },
    useEffect(fn, deps) {
      const index = hooks.cursor++;
      hooks.pending.push({ index, fn, deps });
    },
    useRef(initial) {
      const index = hooks.cursor++;
      if (!(index in hooks.values)) hooks.values[index] = { current: initial };
      return hooks.values[index];
    },
  };
  React.Fragment = Symbol('Fragment');
  const ReactDOM = {
    createPortal(node, target) {
      assert.equal(target, document.body);
      return node;
    },
  };

  function sameDeps(a, b) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  }

  function render() {
    hooks.cursor = 0;
    hooks.pending = [];
    const tree = harness.Control({ sessionId: 'session-1' });
    for (const effect of hooks.pending) {
      const previous = hooks.effects[effect.index];
      if (previous && sameDeps(previous.deps, effect.deps)) continue;
      previous?.cleanup?.();
      hooks.effects[effect.index] = { deps: effect.deps, cleanup: effect.fn() };
    }
    return tree;
  }

  function hostResult(result) {
    return { ok: true, value: { commandId: 'cmd-test', result } };
  }

  const ctx = {
    remote: {
      commands: {
        async execute(sessionId, line, attachments) {
          calls.push({ sessionId, line, attachments });
          if (line === '/hourglass ui') return hostResult({ kind: 'success', text: JSON.stringify(hostStatus) });
          const match = /^\/hourglass (auto|allow|pause)$/.exec(line);
          if (match) {
            const mode = match[1];
            hostStatus = {
              ...hostStatus,
              mode,
              closed: mode === 'pause' || (mode === 'auto' && hostStatus.schedule.isPeak),
              reason: mode === 'pause' ? 'manual-pause' : mode === 'allow' ? 'manual-allow' : hostStatus.schedule.isPeak ? 'peak' : 'off-peak',
              opensAt: mode === 'auto' && hostStatus.schedule.isPeak ? hostStatus.schedule.nextChangeAt : null,
            };
            return hostResult({ kind: 'success', text: '⏳ 错峰闸门 · 已切换' });
          }
          return hostResult({ kind: 'error', text: 'unexpected command' });
        },
      },
    },
    slots: {
      inject(name, callback) {
        assert.equal(name, 'conversation.input.left');
        callback();
      },
      register(options, component) {
        assert.equal(options.name, 'conversation.input.left');
        assert.equal(options.id, 'hourglass');
        harness.Control = component;
      },
    },
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(handler);
      return () => {};
    },
  };

  const plugin = definition.factory((id) => {
    if (id === 'react') return React;
    if (id === 'react-dom') return ReactDOM;
    assert.fail(`unexpected client module: ${id}`);
  });
  const harness = {
    plugin,
    ctx,
    calls,
    timers,
    Control: null,
    render,
    get hostStatus() { return hostStatus; },
    set hostStatus(value) { hostStatus = value; },
    emitExecuted(name, result, sessionId = 'session-1') {
      for (const handler of listeners.get('command/executed') ?? []) handler(sessionId, name, result);
    },
    emitDocumentKey(key) {
      emit(documentListeners, 'keydown', { key, preventDefault() {}, stopPropagation() {} });
    },
    emitWindow(type) {
      emit(windowListeners, type, {});
    },
    get windowListenerCount() {
      return [...windowListeners.values()].reduce((sum, set) => sum + set.size, 0);
    },
    get documentListenerCount() {
      return [...documentListeners.values()].reduce((sum, set) => sum + set.size, 0);
    },
  };
  assert.deepEqual([...plugin.inject], ['slots', 'remote', 'remote.commands']);
  plugin.apply(ctx);
  return harness;
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function find(node, predicate) {
  if (node === null || typeof node !== 'object') return undefined;
  if (predicate(node)) return node;
  for (const child of node.children ?? []) {
    const found = find(child, predicate);
    if (found !== undefined) return found;
  }
  return undefined;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node.children ?? []).map(textOf).join('');
}

function triggerOf(tree) {
  return find(tree, (node) => node.type === 'button' && node.props['aria-haspopup'] === 'menu');
}

function menuOf(tree) {
  return find(tree, (node) => node.props?.role === 'menu');
}

function menuItems(tree) {
  const menu = menuOf(tree);
  return menu === undefined ? [] : [...menu.props.children];
}

function optionLabels(tree) {
  return menuItems(tree).map((option) => String(textOf(option)));
}

function openMenu(harness) {
  const tree = harness.render();
  triggerOf(tree).props.onClick({
    currentTarget: { getBoundingClientRect: () => ({ left: 120, top: 800 }) },
  });
  return harness.render();
}

function pickMode(tree, mode) {
  const option = menuItems(tree).find((node) => node.props['data-mode'] === mode);
  assert.ok(option, `menu must offer ${mode}`);
  option.props.onClick();
}

test('Client reads the real Host state once on mount and shows the live automatic mode', async () => {
  const harness = makeHarness(snapshot('auto', false));
  harness.render();
  await flush();
  const tree = harness.render();
  assert.deepEqual(
    harness.calls.map(({ sessionId, line, attachments }) => ({ sessionId, line, attachments: [...attachments] })),
    [{ sessionId: 'session-1', line: '/hourglass ui', attachments: [] }],
  );
  assert.equal(triggerOf(tree).props['aria-label'], '错峰闸门模式：自动错峰');
  assert.equal(triggerOf(tree).props['aria-expanded'], false);
  assert.equal(menuOf(tree), undefined);
  assert.equal(textOf(triggerOf(tree)), '错峰 · 谷时放行');
  assert.match(triggerOf(tree).props.title, /谷时自动放行/);
  assert.deepEqual([...harness.timers.values()].map(({ ms, interval }) => ({ ms, interval })), [
    { ms: 30000, interval: true },
    { ms: 1800250, interval: false },
  ]);
  assert.equal(harness.calls.length, 1, 'mounting the control must not poll');
});

test('Manual override labels do not corrupt the automatic option (valley and peak)', async () => {
  const valley = makeHarness(snapshot('allow', false));
  valley.render();
  await flush();
  const valleyTree = openMenu(valley);
  assert.equal(triggerOf(valleyTree).props['aria-label'], '错峰闸门模式：强制放行');
  assert.equal(textOf(triggerOf(valleyTree)), '错峰 · 强制放行');
  assert.deepEqual(optionLabels(valleyTree), ['错峰 · 谷时放行', '错峰 · 强制放行', '错峰 · 手动暂停']);
  assert.deepEqual(menuItems(valleyTree).map((option) => option.props['aria-checked']), [false, true, false]);
  assert.match(triggerOf(valleyTree).props.title, /已忽略峰谷时段/);

  const peak = makeHarness(snapshot('pause', true));
  peak.render();
  await flush();
  const peakTree = openMenu(peak);
  assert.equal(triggerOf(peakTree).props['aria-label'], '错峰闸门模式：手动暂停');
  assert.deepEqual(optionLabels(peakTree), ['错峰 · 峰时暂停 · 18:00 恢复', '错峰 · 强制放行', '错峰 · 手动暂停']);
  assert.deepEqual(menuItems(peakTree).map((option) => option.props['aria-checked']), [false, false, true]);
  assert.match(triggerOf(peakTree).props.title, /已全局暂停/);
});

test('Custom dropdown changes go through the Host and update the displayed mode', async () => {
  const harness = makeHarness(snapshot('auto', false));
  harness.render();
  await flush();
  let tree = openMenu(harness);
  pickMode(tree, 'allow');
  await flush();
  tree = harness.render();
  assert.deepEqual(harness.calls.map((call) => call.line), ['/hourglass ui', '/hourglass allow']);
  assert.equal(harness.hostStatus.mode, 'allow');
  assert.equal(menuOf(tree), undefined);
  assert.equal(triggerOf(tree).props['aria-expanded'], false);
  assert.equal(triggerOf(tree).props['aria-label'], '错峰闸门模式：强制放行');
  assert.equal(textOf(triggerOf(tree)), '错峰 · 强制放行');
  assert.equal(harness.windowListenerCount, 0);
  assert.equal(harness.documentListenerCount, 0);
  tree = openMenu(harness);
  assert.equal(optionLabels(tree)[0], '错峰 · 谷时放行');
});

test('A composer /hourglass submission refreshes other controls; unrelated events do not', async () => {
  const harness = makeHarness(snapshot('auto', false));
  harness.render();
  await flush();
  harness.hostStatus = snapshot('pause', false);
  harness.emitExecuted('hourglass', { kind: 'success', text: '⏳ 错峰闸门 · 手动暂停' });
  await flush();
  let tree = harness.render();
  assert.deepEqual(harness.calls.map((call) => call.line), ['/hourglass ui', '/hourglass ui']);
  assert.equal(triggerOf(tree).props['aria-label'], '错峰闸门模式：手动暂停');
  assert.equal(textOf(triggerOf(tree)), '错峰 · 手动暂停');

  harness.emitExecuted('hourglass', { kind: 'error', text: 'bad input' });
  harness.emitExecuted('some-other-command', { kind: 'success', text: 'ok' });
  await flush();
  assert.equal(harness.calls.length, 2, 'only a successful hourglass submission refreshes');
});

test('Menu is an anchored DSH-style surface; backdrop and Escape dismiss it without a Host call', async () => {
  const harness = makeHarness(snapshot('allow', false));
  harness.render();
  await flush();
  let tree = openMenu(harness);
  assert.equal(triggerOf(tree).props['aria-expanded'], true);
  const menu = menuOf(tree);
  assert.ok(menu);
  assert.equal(menu.props['aria-label'], '错峰闸门模式');
  assert.equal(menu.props.style.left, 120);
  assert.equal(menu.props.style.bottom, 106);
  assert.deepEqual(menuItems(tree).map((option) => option.props['data-mode']), ['auto', 'allow', 'pause']);
  assert.equal(harness.windowListenerCount, 1);
  assert.equal(harness.documentListenerCount, 1);
  const style = find(tree, (node) => node.type === 'style');
  assert.match(textOf(style), /--dsw-menu-surface-fill/);
  assert.match(textOf(style), /--dsw-elevation-prominent/);
  assert.match(textOf(style), /--dsw-alias-interactive-bg-hover/);
  assert.doesNotMatch(textOf(style), /background:\s*#fff/i, 'theme variables must replace the native white popup');

  find(tree, (node) => node.props?.className === 'dsh-hg-backdrop').props.onClick();
  tree = harness.render();
  assert.equal(menuOf(tree), undefined);
  assert.equal(triggerOf(tree).props['aria-expanded'], false);
  assert.equal(harness.windowListenerCount, 0);
  assert.equal(harness.documentListenerCount, 0);

  tree = openMenu(harness);
  harness.emitDocumentKey('Escape');
  tree = harness.render();
  assert.equal(menuOf(tree), undefined);
  assert.equal(triggerOf(tree).props['aria-expanded'], false);
  assert.equal(harness.documentListenerCount, 0);
  assert.equal(harness.calls.length, 1, 'dismissing is local and must never alter the Host gate');
});

test('Picking the active mode closes the menu without a redundant command; viewport changes close it', async () => {
  const harness = makeHarness(snapshot('auto', false));
  harness.render();
  await flush();
  let tree = openMenu(harness);
  pickMode(tree, 'auto');
  await flush();
  tree = harness.render();
  assert.equal(menuOf(tree), undefined);
  assert.equal(harness.calls.length, 1);

  tree = openMenu(harness);
  assert.ok(menuOf(tree));
  harness.emitWindow('resize');
  tree = harness.render();
  assert.equal(menuOf(tree), undefined);
  assert.equal(harness.calls.length, 1);
});
