/**
 * dsh-plugin-hourglass — Host half.
 *
 * The official off-peak schedule is enforced at the earliest safe point:
 * `agent/pre-step` runs before the provider request is constructed. While a
 * gate is closed this hook simply waits, so the user's message stays queued
 * and no tokens are spent polling. The matching Client half shows the state
 * and drives the same Gate instance through the `/hourglass` command.
 *
 * Plain Cordis ESM: no Harness packages are imported here, so the bundle is
 * relocatable and survives upgrades of the surrounding application.
 */

import { abortReason, Gate, formatStatusZh } from './src/gate.js';
import { MODES } from './src/schedule.js';

/** Cordis waits for the command registry before activating this Host half. */
export const inject = ['commands'];

const HELP = [
  '⏳ 错峰闸门命令',
  '/hourglass status — 查看当前时段、闸门状态和倒计时',
  '/hourglass auto — 自动：高峰暂停，谷期放行',
  '/hourglass allow — 强制放行，忽略峰谷时段',
  '/hourglass pause — 全局暂停，直到执行 auto 或 allow',
  '也支持中文别名：状态 / 自动 / 放行 / 暂停',
].join('\n');

const VERBS = new Map([
  ['', 'status'],
  ['status', 'status'],
  ['状态', 'status'],
  ['auto', 'auto'],
  ['自动', 'auto'],
  ['allow', 'allow'],
  ['on', 'allow'],
  ['放行', 'allow'],
  ['pause', 'pause'],
  ['off', 'pause'],
  ['暂停', 'pause'],
  ['ui', 'ui'],
  ['help', 'help'],
  ['帮助', 'help'],
]);

function errorText(text) {
  return { kind: 'error', text };
}

function successText(text) {
  return { kind: 'success', text };
}

/** Create the command handler bound to one Gate. Exported for focused tests. */
export function createCommandHandler(gate) {
  return (invocation) => {
    const raw = (invocation.rawInput ?? '').trim();
    const pieces = raw.split(/\s+/u);
    const verb = (pieces[0] ?? '').toLowerCase();
    const action = VERBS.get(verb);

    if (action === undefined) {
      return errorText(`未知操作「${pieces[0]}」。\n\n${HELP}`);
    }
    if (action === 'help') return successText(HELP);
    if (action === 'ui') return successText(JSON.stringify(gate.getStatus()));
    if (action === 'status') return successText(formatStatusZh(gate.getStatus()));
    if (pieces.length > 1) {
      return errorText(`/${raw.replace(/\s+/gu, ' ')} 带有额外参数。\n\n${HELP}`);
    }

    try {
      gate.setMode(action);
      return successText(formatStatusZh(gate.getStatus()));
    } catch (error) {
      return errorText(`切换模式失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };
}

/**
 * Cordis Host entry point.
 * @param {object} ctx Host plugin context.
 * @param {{mode?: 'auto'|'allow'|'pause', providers?: string[], extraHolidays?: string[]}} [config]
 */
export function apply(ctx, config) {
  // Validation happens here, at load time, before either half of the plugin
  // can expose a half-configured gate.
  const gate = new Gate(config);

  ctx.effect(() => () => gate.dispose(), 'hourglass: release parked model steps on unload');

  // Registered once on the Host; all sessions, including subagents using an
  // eligible provider, pass through this same hook and Gate.
  ctx.on('agent/pre-step', async (payload, next) => {
    const signal = payload.signal;
    if (signal?.aborted) throw abortReason(signal);
    const selection = payload.modelSelection ?? payload.agent?.modelSelection;
    await gate.waitForProvider(selection?.provider, signal, {
      sessionId: payload.agent?.sessionId ?? payload.agent?.id,
    });
    // Cancellation while parked, or immediately before next(), must abort the
    // step; next() itself is called exactly once and its errors are not retried.
    if (signal?.aborted) throw abortReason(signal);
    return next();
  });

  if (ctx.commands !== undefined && typeof ctx.commands.register === 'function') {
    ctx.effect(() => ctx.commands.register({
      name: 'hourglass',
      description: '错峰闸门：查看峰谷状态，切换自动/强制放行/手动暂停（status | auto | allow | pause）',
      recordInput: false,
      handler: createCommandHandler(gate),
    }), 'hourglass: slash command');
  }
}

// Exported for tests and for advanced users embedding the gate; the default
// Cordis lifecycle uses apply above.
export { Gate, MODES };
export { formatStatusZh };
export { scheduleAt, normalizeConfig } from './src/schedule.js';
