/*
 * dsh-plugin-hourglass — Client half.
 *
 * A compact control in the composer tool row. It reads the Host Gate through
 * the already-installed `/hourglass` command; it never keeps a second gate or
 * decides on its own whether a model call may run. Its popup follows DSH's
 * own menu surface, type scale, spacing and interaction colors.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-hourglass',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const MODES = ['auto', 'allow', 'pause'];
    const MODE_NAME = { auto: '自动错峰', allow: '强制放行', pause: '手动暂停' };

    function errorMessage(error) {
      return error instanceof Error ? error.message : String(error);
    }

    function timeText(epochMs) {
      try {
        return new Intl.DateTimeFormat('zh-CN', {
          timeZone: 'Asia/Shanghai',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(new Date(epochMs));
      } catch {
        return '';
      }
    }

    function remainingText(epochMs, now) {
      const minutes = Math.max(1, Math.ceil((epochMs - now) / 60000));
      if (minutes >= 1440) {
        const days = Math.floor(minutes / 1440);
        const hours = Math.floor((minutes % 1440) / 60);
        return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`;
      }
      if (minutes >= 60) {
        const hours = Math.floor(minutes / 60);
        const rest = minutes % 60;
        return rest > 0 ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
      }
      return `${minutes} 分钟`;
    }

    function isStatus(value) {
      return value !== null && typeof value === 'object'
        && MODES.includes(value.mode)
        && value.schedule !== null && typeof value.schedule === 'object'
        && typeof value.schedule.isPeak === 'boolean';
    }

    function viewOf(status, now) {
      if (status === null) {
        return { label: '错峰 · 读取状态…', dot: 'var(--dsw-alias-label-tertiary, #8b93a1)', autoLabel: '错峰 · 自动', tone: 'neutral' };
      }
      const opens = typeof status.opensAt === 'number' && Number.isFinite(status.opensAt);
      // The "auto" option describes what automatic mode would do at this
      // instant, independent of whether a manual override is active now.
      const autoResume = status.schedule.isPeak && typeof status.schedule.nextChangeAt === 'number'
        ? ` · ${timeText(status.schedule.nextChangeAt)} 恢复` : '';
      const autoLabel = status.schedule.isPeak ? `错峰 · 峰时暂停${autoResume}` : '错峰 · 谷时放行';
      if (status.mode === 'pause') {
        return { label: '错峰 · 手动暂停', dot: '#f0526a', autoLabel, tone: 'rose' };
      }
      if (status.mode === 'allow') {
        return { label: '错峰 · 强制放行', dot: '#4388e8', autoLabel, tone: 'blue' };
      }
      if (status.closed) {
        const resume = opens ? ` · ${timeText(status.opensAt)} 恢复` : '';
        return { label: `峰时暂停${resume}`, dot: '#e69b24', autoLabel: `错峰 · 峰时暂停${resume}`, tone: 'amber' };
      }
      return { label: '错峰 · 谷时放行', dot: '#20ad83', autoLabel: '错峰 · 谷时放行', tone: 'teal' };
    }

    const TONES = {
      neutral: { background: 'color-mix(in srgb, var(--dsw-alias-label-primary, #687386) 10%, transparent)' },
      teal: { background: 'color-mix(in srgb, #20ad83 14%, transparent)' },
      amber: { background: 'color-mix(in srgb, #e69b24 18%, transparent)' },
      rose: { background: 'color-mix(in srgb, #f0526a 15%, transparent)' },
      blue: { background: 'color-mix(in srgb, #4388e8 14%, transparent)' },
    };

    // The surface, radius, elevation, type and hover tokens are the same ones
    // DSH's built-in Menu uses. Variables make the popup follow the active
    // theme (including a light theme) instead of carrying fixed dark colors.
    const CONTROL_CSS = `
.dsh-hg-root { position: relative; display: inline-flex; align-items: center; }
.dsh-hg-trigger {
  height: 28px; display: inline-flex; align-items: center; gap: 6px;
  padding: 0 8px 0 10px; margin: 0; border: 0; border-radius: 8px;
  color: var(--dsw-alias-label-primary, #1f2937);
  font-family: inherit; font-size: 12px; font-weight: 550; line-height: 20px;
  white-space: nowrap; cursor: pointer;
  transition: background-color 180ms ease, opacity 180ms ease, filter 140ms ease;
}
.dsh-hg-trigger:not(:disabled):hover { filter: brightness(1.09); }
.dsh-hg-trigger:disabled { cursor: progress; }
.dsh-hg-trigger:focus-visible { outline: 2px solid var(--dsw-alias-border-focus, #4b8bf5); outline-offset: 1px; }
.dsh-hg-trigger-label { display: inline-block; }
.dsh-hg-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.dsh-hg-caret { display: inline-flex; flex: none; opacity: .68; transition: transform 150ms ease, opacity 150ms ease; }
.dsh-hg-trigger[aria-expanded="true"] .dsh-hg-caret { transform: rotate(180deg); opacity: 1; }
.dsh-hg-backdrop { position: fixed; inset: 0; z-index: 1100; background: transparent; }
.dsh-hg-menu {
  position: fixed; z-index: 1101; box-sizing: border-box;
  display: flex; flex-direction: column; width: max-content;
  min-width: 216px; max-width: min(340px, calc(100vw - 24px));
  padding: 6px; border: 0; border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-menu-surface-fill, rgba(37, 38, 41, .96));
  -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter, blur(20px));
  backdrop-filter: var(--dsw-menu-backdrop-filter, blur(20px));
  box-shadow: var(--dsw-elevation-prominent, 0 12px 40px rgba(0, 0, 0, .38));
  color: var(--dsw-alias-label-primary, #eceef2);
  transform-origin: left bottom;
  animation: dsh-hg-menu-enter 140ms cubic-bezier(.2, .8, .2, 1);
}
.dsh-hg-option {
  appearance: none; -webkit-appearance: none; box-sizing: border-box;
  width: 100%; min-height: 34px; display: flex; align-items: center; gap: 8px;
  margin: 0; padding: 7px 8px; border: 0; border-radius: var(--dsw-radius-md, 10px);
  background: transparent; color: var(--dsw-alias-label-primary, #eceef2);
  font-family: inherit; font-size: 13px; font-weight: 500; line-height: 20px;
  text-align: left; white-space: nowrap; cursor: pointer;
  transition: background-color 120ms ease;
}
.dsh-hg-option:hover, .dsh-hg-option:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, .08));
  outline: none;
}
.dsh-hg-option:active { background: var(--dsw-alias-interactive-bg-active, rgba(255, 255, 255, .12)); }
.dsh-hg-option-icon { display: inline-flex; flex: none; width: 16px; height: 16px; opacity: .86; }
.dsh-hg-option[aria-checked="true"] .dsh-hg-option-icon { opacity: 1; }
.dsh-hg-option-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dsh-hg-option-check { display: inline-flex; flex: none; width: 16px; height: 16px; color: var(--dsw-alias-label-primary, #eceef2); }
@keyframes dsh-hg-menu-enter {
  from { opacity: 0; transform: translateY(4px) scale(.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-hg-menu { animation: none; }
  .dsh-hg-caret, .dsh-hg-option, .dsh-hg-trigger { transition: none; }
}
`;

    // Optional portal: render the popup in the top layer of the normal DOM
    // flow so composer overflow can never clip it. If a host does not expose
    // ReactDOM to dynamic client modules, fixed positioning is the fallback.
    let ReactDOM = null;
    try { ReactDOM = require('react-dom'); } catch { /* fixed-position fallback */ }

    function canPortal() {
      return ReactDOM !== null && typeof ReactDOM.createPortal === 'function' && typeof document !== 'undefined';
    }

    function svgProps(extra) {
      return {
        viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        ...extra,
      };
    }

    function ModeIcon({ mode }) {
      if (mode === 'allow') {
        return h('svg', svgProps(),
          h('circle', { cx: 12, cy: 12, r: 8.5 }),
          h('path', { d: 'm10 8.6 5.2 3.4-5.2 3.4Z' }));
      }
      if (mode === 'pause') {
        return h('svg', svgProps(),
          h('circle', { cx: 12, cy: 12, r: 8.5 }),
          h('path', { d: 'M9.5 8.5v7M14.5 8.5v7' }));
      }
      return h('svg', svgProps(),
        h('circle', { cx: 12, cy: 12, r: 8.5 }),
        h('path', { d: 'M12 7.2v5.1l3.3 2' }));
    }

    function CheckIcon() {
      return h('svg', svgProps({ width: 16, height: 16, strokeWidth: 1.8 }),
        h('path', { d: 'm5.2 12.4 4.3 4.3L18.8 7.5' }));
    }

    function CaretIcon() {
      return h('svg', svgProps({ width: 12, height: 12, strokeWidth: 1.8 }),
        h('path', { d: 'm7 10 5 5 5-5' }));
    }

    function tipOf(status, view, now) {
      if (status === null) return '错峰闸门：正在读取宿主的真实状态…';
      const s = status.schedule;
      const lines = [
        `错峰闸门 · ${MODE_NAME[status.mode]}`,
        `北京时间 ${s.date} ${s.time} · ${s.isPeak ? '高峰时段' : '谷时 / 空闲时段'}`,
      ];
      if (status.mode === 'auto' && status.closed && typeof status.opensAt === 'number') {
        lines.push(`新模型调用已暂停，预计 ${remainingText(status.opensAt, now)} 后（${timeText(status.opensAt)}）自动恢复。`);
      } else if (status.mode === 'auto') {
        lines.push('谷时自动放行；进入高峰时段后自动暂停新的模型调用。');
      } else if (status.mode === 'allow') {
        lines.push('已忽略峰谷时段，所有调用立即放行。');
      } else {
        lines.push('已全局暂停，所有 provider 的新模型调用都会等待，直到选择自动或强制放行。');
      }
      if (typeof status.waiting === 'number' && status.waiting > 0) {
        lines.push(`当前有 ${status.waiting} 个对话正在等待。`);
      }
      lines.push('点击此处选择：自动错峰 / 强制放行 / 手动暂停。');
      return lines.join('\n');
    }

    function predicted(status, mode) {
      if (status === null) return null;
      const next = { ...status, mode, waiting: 0 };
      delete next.opensAt;
      if (mode === 'pause') {
        next.closed = true;
        next.reason = 'manual-pause';
      } else if (mode === 'allow') {
        next.closed = false;
        next.reason = 'manual-allow';
      } else if (status.schedule.isPeak) {
        next.closed = true;
        next.reason = 'peak';
        if (typeof status.schedule.nextChangeAt === 'number') next.opensAt = status.schedule.nextChangeAt;
      } else {
        next.closed = false;
        next.reason = 'off-peak';
      }
      return next;
    }

    return {
      // `remote.commands` is a Cordis sub-service: declaring only `remote`
      // is not enough, and property access throws while that service is absent.
      inject: ['slots', 'remote', 'remote.commands'],
      apply(ctx) {
        // One small shared store for all mounted composer controls. Status is
        // fetched on first use, at real peak/valley boundaries and on retry;
        // there is no constant polling and therefore no periodic model traffic.
        let snapshot = { status: null, loading: false, error: null, action: null };
        const listeners = new Set();
        let inFlight = null;

        function publish(patch) {
          snapshot = { ...snapshot, ...patch };
          for (const listener of listeners) listener(snapshot);
        }

        async function execute(sessionId, line) {
          const result = await ctx.remote.commands.execute(sessionId, line, []);
          if (!result || result.ok !== true) {
            const error = result?.error;
            throw new Error(error?.message ?? error?.code ?? '远程调用失败');
          }
          if (result.value === undefined) throw new Error('当前界面尚未提供 /hourglass 命令');
          const outcome = result.value.result;
          if (!outcome || outcome.kind !== 'success') {
            throw new Error(outcome?.text ?? '错峰命令执行失败');
          }
          return typeof outcome.text === 'string' ? outcome.text : '';
        }

        async function refresh(sessionId, force) {
          if (inFlight !== null) return inFlight;
          const nextChangeAt = snapshot.status?.schedule?.nextChangeAt;
          if (force !== true && snapshot.status !== null
            && typeof nextChangeAt === 'number' && Date.now() < nextChangeAt) return undefined;

          publish({ loading: true, error: null });
          const request = (async () => {
            try {
              const text = await execute(sessionId, '/hourglass ui');
              let parsed;
              try {
                parsed = JSON.parse(text);
              } catch {
                throw new Error('宿主返回了无法解析的错峰状态');
              }
              if (!isStatus(parsed)) throw new Error('宿主返回的错峰状态格式不兼容');
              publish({ status: parsed, loading: false, error: null });
            } catch (error) {
              publish({ loading: false, error: errorMessage(error) });
            }
          })();
          inFlight = request;
          request.finally(() => {
            if (inFlight === request) inFlight = null;
          });
          return request;
        }

        async function changeMode(sessionId, mode) {
          if (snapshot.action !== null || snapshot.status === null || !MODES.includes(mode)) return;
          if (mode === snapshot.status.mode) return;
          publish({ action: mode, error: null });
          try {
            await execute(sessionId, `/hourglass ${mode}`);
            publish({ status: predicted(snapshot.status, mode), action: null, error: null });
          } catch (error) {
            publish({ action: null, error: errorMessage(error) });
          }
        }

        // The composer's own `/hourglass` submissions do not pass through
        // changeMode (and may target another session). Re-read the shared
        // Host gate after a successful local submission so every control in
        // this window shows the authoritative mode. Our own remote calls do
        // not emit this local acknowledgment, so this cannot form a loop.
        ctx.on('command/executed', (sessionId, name, result) => {
          if (name === 'hourglass' && result?.kind === 'success') void refresh(sessionId, true);
        });

        function HourglassControl({ sessionId }) {
          const [state, setState] = React.useState(snapshot);
          const [now, setNow] = React.useState(() => Date.now());
          const [open, setOpen] = React.useState(false);
          const [menuPos, setMenuPos] = React.useState(null);
          const triggerRef = React.useRef(null);
          const menuRef = React.useRef(null);

          React.useEffect(() => {
            listeners.add(setState);
            setState(snapshot);
            const nextChangeAt = snapshot.status?.schedule?.nextChangeAt;
            if (snapshot.status === null || (typeof nextChangeAt === 'number' && Date.now() >= nextChangeAt)) {
              void refresh(sessionId, true);
            }
            return () => listeners.delete(setState);
          }, [sessionId]);

          React.useEffect(() => {
            const timer = window.setInterval(() => setNow(Date.now()), 30000);
            return () => window.clearInterval(timer);
          }, []);

          const nextChangeAt = state.status?.schedule?.nextChangeAt;
          React.useEffect(() => {
            if (typeof nextChangeAt !== 'number') return undefined;
            let stopped = false;
            let timer;
            const check = () => {
              if (stopped) return;
              if (Date.now() < nextChangeAt) {
                timer = window.setTimeout(check, Math.max(250, nextChangeAt - Date.now() + 250));
                return;
              }
              void refresh(sessionId, true).finally(() => {
                if (!stopped && snapshot.status?.schedule?.nextChangeAt === nextChangeAt) {
                  timer = window.setTimeout(check, 15000);
                }
              });
            };
            timer = window.setTimeout(check, Math.max(0, Math.min(2147483647, nextChangeAt - Date.now() + 250)));
            return () => {
              stopped = true;
              window.clearTimeout(timer);
            };
          }, [nextChangeAt, sessionId]);

          const status = state.status;
          const view = viewOf(status, now);
          const busy = state.loading && status === null || state.action !== null;
          const menuOpen = open && menuPos !== null && status !== null && !busy;
          const tip = tipOf(status, view, now) + (state.error ? `\n状态同步失败：${state.error}` : '');

          React.useEffect(() => {
            if (!menuOpen) return undefined;
            const close = () => setOpen(false);
            const onKeyDown = (event) => {
              if (event.key === 'Escape') {
                event.preventDefault?.();
                event.stopPropagation?.();
                setOpen(false);
                triggerRef.current?.focus?.();
                return;
              }
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
              const buttons = Array.from(menuRef.current?.querySelectorAll?.('[role="menuitemradio"]') ?? []);
              if (buttons.length === 0) return;
              event.preventDefault?.();
              let index = buttons.indexOf(document.activeElement);
              if (event.key === 'Home') index = 0;
              else if (event.key === 'End') index = buttons.length - 1;
              else if (event.key === 'ArrowDown') index = index < 0 ? 0 : (index + 1) % buttons.length;
              else index = index < 0 ? buttons.length - 1 : (index - 1 + buttons.length) % buttons.length;
              buttons[index]?.focus?.();
            };
            window.addEventListener('resize', close);
            document.addEventListener('keydown', onKeyDown, true);
            return () => {
              window.removeEventListener('resize', close);
              document.removeEventListener('keydown', onKeyDown, true);
            };
          }, [menuOpen]);

          if (status === null) {
            return h('button', {
              type: 'button',
              title: tip,
              disabled: state.loading,
              onClick: () => { void refresh(sessionId, true); },
              style: {
                height: 28, display: 'inline-flex', alignItems: 'center', gap: 6,
                padding: '0 10px', border: 'none', borderRadius: 8,
                background: TONES.neutral.background,
                color: state.error ? '#d9485f' : 'var(--dsw-alias-label-secondary, #687386)',
                fontFamily: 'inherit', fontSize: 12, fontWeight: 500, lineHeight: '20px',
                cursor: state.loading ? 'progress' : 'pointer', whiteSpace: 'nowrap',
              },
            }, h('span', { 'aria-hidden': true, style: { width: 7, height: 7, borderRadius: '50%', background: view.dot, flex: 'none' } }),
            state.error ? '错峰 · 点击重试读取' : '错峰 · 读取状态…');
          }

          function toggleMenu(event) {
            if (busy) return;
            if (open) {
              setOpen(false);
              return;
            }
            const rect = event?.currentTarget?.getBoundingClientRect?.();
            if (!rect) return;
            const width = typeof window.innerWidth === 'number' ? window.innerWidth : 1280;
            const height = typeof window.innerHeight === 'number' ? window.innerHeight : 800;
            // Keep the popup above the trigger, like the other composer menus.
            // Fixed coordinates stay correct inside the composer's scroll area.
            const maxLeft = Math.max(12, width - 264);
            setMenuPos({
              left: Math.max(12, Math.min(rect.left, maxLeft)),
              bottom: Math.max(12, height - rect.top + 6),
            });
            setOpen(true);
          }

          function closeMenu(restoreFocus) {
            setOpen(false);
            if (restoreFocus) triggerRef.current?.focus?.();
          }

          function chooseMode(mode) {
            closeMenu(true);
            if (mode === status.mode) return;
            void changeMode(sessionId, mode);
          }

          const options = MODES.map((mode) => {
            const checked = status.mode === mode;
            return h('button', {
              key: mode,
              type: 'button',
              role: 'menuitemradio',
              'aria-checked': checked,
              'data-mode': mode,
              className: 'dsh-hg-option',
              onClick: () => chooseMode(mode),
            },
            h('span', { className: 'dsh-hg-option-icon' }, h(ModeIcon, { mode })),
            h('span', { className: 'dsh-hg-option-label' }, mode === 'auto' ? view.autoLabel : `错峰 · ${MODE_NAME[mode]}`),
            h('span', { className: 'dsh-hg-option-check', 'aria-hidden': true, style: checked ? undefined : { visibility: 'hidden' } }, h(CheckIcon)));
          });

          const popup = menuOpen ? h(React.Fragment, null,
            h('div', {
              className: 'dsh-hg-backdrop',
              'aria-hidden': true,
              onClick: () => closeMenu(true),
            }),
            h('div', {
              ref: menuRef,
              className: 'dsh-hg-menu',
              role: 'menu',
              'aria-label': '错峰闸门模式',
              style: { left: menuPos.left, bottom: menuPos.bottom },
            }, options)) : null;

          return h(React.Fragment, null,
            h('style', { key: 'hourglass-style' }, CONTROL_CSS),
            h('span', { className: 'dsh-hg-root', key: 'hourglass-control' },
              h('button', {
                type: 'button',
                ref: triggerRef,
                className: 'dsh-hg-trigger',
                title: tip,
                'aria-label': `错峰闸门模式：${MODE_NAME[status.mode]}`,
                'aria-haspopup': 'menu',
                'aria-expanded': menuOpen,
                disabled: busy,
                onClick: toggleMenu,
                style: { background: TONES[view.tone].background, opacity: busy ? 0.62 : 1 },
              },
              h('span', { className: 'dsh-hg-dot', 'aria-hidden': true, style: { background: view.dot } }),
              h('span', { className: 'dsh-hg-trigger-label' }, status.mode === 'auto' ? view.autoLabel : view.label),
              h('span', { className: 'dsh-hg-caret' }, h(CaretIcon)))),
            menuOpen ? (canPortal() ? ReactDOM.createPortal(popup, document.body) : popup) : null);
        }

        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'hourglass',
          order: 30,
          label: '错峰闸门',
        }, HourglassControl));
      },
    };
  },
});
