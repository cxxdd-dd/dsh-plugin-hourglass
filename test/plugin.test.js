import test from 'node:test';
import assert from 'node:assert/strict';

import { apply, createCommandHandler } from '../index.js';
import { Gate } from '../src/gate.js';

/** Minimal Host context that captures exactly what the plugin registers. */
function loadPlugin(config, runtime) {
  const hooks = [];
  const commands = new Map();
  const cleanups = [];
  const ctx = {
    on(event, handler) {
      const record = { event, handler };
      hooks.push(record);
      return () => {};
    },
    effect(setup) {
      const cleanup = setup();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    commands: {
      register(definition) {
        commands.set(definition.name, definition);
        return () => { commands.delete(definition.name); };
      },
    },
  };
  // Most wrapped tests call apply directly; the wrapper with an injected clock
  // lives below for time-dependent Host integration.
  apply(ctx, config);
  return { ctx, hooks, commands, cleanups };
}

test('apply registers one pre-step hook and the discoverable /hourglass command', () => {
  const { hooks, commands } = loadPlugin({ mode: 'allow' });
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0].event, 'agent/pre-step');
  assert.equal(commands.size, 1);
  const command = commands.get('hourglass');
  assert.equal(command.name, 'hourglass');
  assert.equal(command.recordInput, false);
  assert.match(command.description, /错峰闸门/);
  assert.equal(typeof command.handler, 'function');
});

test('the pre-step hook calls next exactly once in valley/forced-open', async () => {
  const { hooks } = loadPlugin({ mode: 'allow' });
  let calls = 0;
  const result = await hooks[0].handler({
    modelSelection: { provider: 'deepseek-account', model: 'deepseek-chat' },
    signal: new AbortController().signal,
  }, async () => { calls += 1; return 'downstream-result'; });
  assert.equal(calls, 1);
  assert.equal(result, 'downstream-result');
});

test('errors thrown by next() propagate untouched and next() is never retried', async () => {
  const { hooks } = loadPlugin({ mode: 'allow' });
  let calls = 0;
  const failure = new Error('provider request failed downstream');
  await assert.rejects(hooks[0].handler({ modelSelection: { provider: 'deepseek-account' } }, async () => {
    calls += 1;
    throw failure;
  }), (error) => error === failure);
  assert.equal(calls, 1);
});

test('an already-aborted signal never calls next, even while allowed', async () => {
  const { hooks } = loadPlugin({ mode: 'allow' });
  let calls = 0;
  const controller = new AbortController();
  controller.abort(new Error('cancelled before pre-step'));
  await assert.rejects(hooks[0].handler({ modelSelection: { provider: 'deepseek-account' }, signal: controller.signal }, async () => {
    calls += 1;
  }), /cancelled before pre-step/);
  assert.equal(calls, 0);
});

test('manual pause parks the real pre-step hook; /hourglass allow wakes it without a model call', async () => {
  const { hooks, commands } = loadPlugin({ mode: 'pause' });
  const command = commands.get('hourglass');
  const paused = hooks[0].handler({
    modelSelection: { provider: 'deepseek-account' },
    agent: { id: 'agent-1', sessionId: 'session-1' },
    signal: new AbortController().signal,
  }, async () => 'resumed');
  let settled = false;
  paused.then(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  const allowed = await command.handler({ rawInput: ' allow', agent: {}, signal: new AbortController().signal });
  assert.equal(allowed.kind, 'success');
  assert.match(allowed.text, /已强制放行/);
  // Wait briefly for the promise chain (gate resolution -> next()).
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, true);
  assert.equal(await paused, 'resumed');
  // Another call now passes straight through in forced-allow.
  let resumedAgain = false;
  assert.equal(await hooks[0].handler({ modelSelection: { provider: 'deepseek-account' } }, async () => 'ok'), 'ok');
  resumedAgain = true;
  assert.equal(resumedAgain, true);
  // Parse the UI's machine-readable response through the real command too.
  const ui = await command.handler({ rawInput: ' ui', agent: {}, signal: new AbortController().signal });
  assert.equal(ui.kind, 'success');
  const json = JSON.parse(ui.text);
  assert.equal(json.mode, 'allow');
  assert.equal(json.closed, false);
});

test('aborting a paused real pre-step rejects it and calls next zero times', async () => {
  const { hooks } = loadPlugin({ mode: 'pause' });
  let calls = 0;
  const controller = new AbortController();
  const pending = hooks[0].handler({ modelSelection: { provider: 'deepseek-account' }, signal: controller.signal }, async () => { calls += 1; });
  const reason = Object.assign(new Error('cancelled while paused'), { name: 'AbortError' });
  controller.abort(reason);
  await assert.rejects(pending, (error) => error === reason);
  assert.equal(calls, 0);
});

test('Chinese aliases and invalid command input return useful, typed command results', async () => {
  const gate = new Gate({ mode: 'auto' });
  const handler = createCommandHandler(gate);
  const invoke = (rawInput) => handler({ rawInput, agent: {}, signal: new AbortController().signal });
  const help = await invoke(' help ');
  assert.equal(help.kind, 'success');
  assert.match(help.text, /错峰闸门命令/);
  const pause = await invoke(' 暂停 ');
  assert.equal(pause.kind, 'success');
  assert.match(pause.text, /已暂停/);
  assert.equal(JSON.parse((await invoke(' ui ')).text).mode, 'pause');
  const status = await invoke(' 状态 ');
  assert.match(status.text, /手动暂停/);
  const allow = await invoke(' 放行 ');
  assert.match(allow.text, /已强制放行/);
  const auto = await invoke(' 自动 ');
  assert.match(auto.text, /错峰闸门 · 自动/);
  const unknown = await invoke(' nap');
  assert.equal(unknown.kind, 'error');
  assert.match(unknown.text, /未知操作/);
  const extra = await invoke(' pause now');
  assert.equal(extra.kind, 'error');
  assert.match(extra.text, /额外参数/);
  assert.equal(gate.getStatus().mode, 'auto');
  // status and ui do not mutate the gate.
  const again = await invoke(' status ');
  assert.match(again.text, /错峰闸门 · 自动/);
  gate.dispose();
});

test('invalid config fails at plugin load instead of silently opening', () => {
  assert.throws(() => loadPlugin({ mode: 'off' }), /config.mode/);
  assert.throws(() => loadPlugin({ providers: ['deep*seek'] }), /trailing/);
});
