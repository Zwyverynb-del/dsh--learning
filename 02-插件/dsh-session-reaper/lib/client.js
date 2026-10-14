/**
 * 客户端半侧：往"会话行「…」菜单"里加一条**删除会话**。
 *
 * 依据（0.2.0-rc.2 的 slot catalog）：
 * - `sidebar.workspaces.session.menu.item`：list slot，root 作用域，官方已占 pin(100)/rename(200)/
 *   fork(300)/archive(400)，本插件排 450（紧跟"归档"后面）。
 * - ownerProps：`{ sessionId, displayTitle }`；slotInject 提供 `useMenuOpenState` 钩子关菜单。
 * - 注册写法只有一种：`ctx.slots.inject(key, () => ctx.slots.register({name, id, order}, Component))`
 *   —— `inject` 必需，因为父 slot 可能尚未声明。
 *
 * 删除动作**不在浏览器里做**：文件系统操作落在宿主（lib/routes.js 的 `/api/session-reaper/delete`）。
 * 这里只负责确认、调用、刷新。
 */
/* ── 左栏「归档会话隐藏」一次性复位（2026-10-09 加）────────────────────────────
 * 需求：用户要「把归档会话隐藏起来」。官方视图选项是三态 —— 隐藏已归档（默认）/
 *   全部对话（显示已归档）/ 仅显示已归档，状态由客户端 store 持久化在 localStorage
 *   键 `dsh.workspace.view.v5` 的 `archivedFilter` 字段（见 @deepseek-ai/dsh-client-store
 *   的 attachPersistence：建 store 时读一次，此后每次状态变更写回）。2026-10-09 实测
 *   该值停在 "show"，于是左栏里归档会话与正常会话混排。
 * 语义（刻意保守，**别改成"强制锁死"**）：
 *   · 只在脚本装载时把非 default 的值复位成 "default"，并在 0/500/2000ms 三个检查点
 *     确认一次 —— 躲开「store 已把旧值 hydrate 进内存、稍后又写回 localStorage」的时序竞争；
 *   · 一旦读到 default 就写哨兵 `fayi.hideArchivedReset.v1` 并**就此收手**：你之后在视图
 *     选项里主动选"显示已归档"不会被抢回去（reaper 清理流程正需要看归档会话）；
 *   · 全程 try/catch：复位是锦上添花，失败只 warn，绝不阻断插件本身
 *     （2026-09-21 纪律：归档过滤不能把 @ 补全 / 会话菜单整体弄挂）。
 * 回退：删掉哨兵键 = 下次装载"再跑一次"；彻底取消 = 删掉本段代码（不动下面的菜单项）。
 */
(function hideArchivedOnce() {
    var KEY = 'dsh.workspace.view.v5';
    var SENTINEL = 'fayi.hideArchivedReset.v1';
    var CHECKPOINTS = [0, 500, 2000];
    function attempt() {
        if (window.localStorage.getItem(SENTINEL) !== null) return true;   // 已复位过，别再插手
        var raw = window.localStorage.getItem(KEY);
        if (raw !== null) {
            var state = JSON.parse(raw);
            if (state && typeof state === 'object'
                && state.archivedFilter !== undefined && state.archivedFilter !== 'default') {
                state.archivedFilter = 'default';
                window.localStorage.setItem(KEY, JSON.stringify(state));
                console.info('[dsh-session-reaper] 左栏归档可见性已复位为「隐藏已归档」');
                return false;                                              // 让下一个检查点确认
            }
        }
        window.localStorage.setItem(SENTINEL, new Date().toISOString());
        return true;
    }
    function run(index) {
        var finished;
        try {
            finished = attempt();
        } catch (error) {
            console.warn('[dsh-session-reaper] 复位归档可见性失败（忽略）：', error);
            return;
        }
        if (finished) return;
        if (index >= CHECKPOINTS.length - 1) {                              // 最后一站务必收手
            try { window.localStorage.setItem(SENTINEL, new Date().toISOString()); } catch (error) { /* 忽略 */ }
            return;
        }
        setTimeout(function () { run(index + 1); }, CHECKPOINTS[index + 1] - CHECKPOINTS[index]);
    }
    try {
        if (typeof window !== 'undefined' && window.localStorage) run(0);
    } catch (error) {
        console.warn('[dsh-session-reaper] 复位归档可见性不可用（忽略）：', error);
    }
})();

window.__ModuleLoader__.load({
    id: 'dsh-session-reaper',
    factory(require) {
        const React = require('react');
        const MENU_SLOT = 'sidebar.workspaces.session.menu.item';

        async function callReaper(path, body) {
            const res = await fetch(`/api/session-reaper/${path}`, {
                method: body === undefined ? 'GET' : 'POST',
                headers: body === undefined ? undefined : { 'content-type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            let payload;
            try {
                payload = await res.json();
            } catch {
                payload = {};
            }
            return { status: res.status, payload };
        }

        /** 删除成功后尽力让左栏刷新（拿不到官方刷新入口就留给用户手动刷新）。 */
        async function refreshSidebar(ctx) {
            const candidates = [
                () => ctx.get('sessions')?.reload?.(),
                () => ctx.get('sessions')?.refresh?.(),
                () => ctx.get('workspaces')?.reload?.(),
            ];
            for (const attempt of candidates) {
                try {
                    const r = attempt();
                    if (r !== undefined) {
                        await r;
                        return true;
                    }
                } catch {
                    /* 换下一个入口 */
                }
            }
            return false;
        }

        function makeMenuItem(ctx) {
            return function DeleteSessionMenuItem(props) {
                const { sessionId, displayTitle, useMenuOpenState } = props;
                const [hover, setHover] = React.useState(false);
                const closeMenu = typeof useMenuOpenState === 'function' ? useMenuOpenState()[1] : () => {};
                const onClick = async () => {
                    closeMenu();
                    const name = displayTitle || sessionId;
                    const ok = typeof window.confirm === 'function'
                        ? window.confirm(`把会话「${name}」移入回收站？\n\n可还原：在对话框里运行  /del restore <批次>`)
                        : true;
                    if (!ok) return;
                    try {
                        let { status, payload } = await callReaper('delete', { ids: [sessionId] });
                        /* 2026-10-14 加：宿主把"在这个 App 里打开过的会话"都算运行中，
                           而菜单项从不传 force ⇒ 这类会话永远删不掉（只看到一句 409 文案）。
                           被 409 挡下时**再问一次**，用户点头才带 force 重试：
                           默认仍然拒删（安全姿势不变），但出口不再堵死。*/
                        const refused = Array.isArray(payload?.refused) && payload.refused.includes(sessionId);
                        if (status === 409 && refused) {
                            const forced = typeof window.confirm === 'function'
                                ? window.confirm(
                                    `「${name}」被宿主判定为“运行中”，删除被拒。\n\n`
                                    + `常见原因：它在这个 App 里打开过（还留在某个标签页 / 宿主内存里）。\n\n`
                                    + `强制移入回收站？\n`
                                    + `· 可还原：/del restore <批次>\n`
                                    + `· 若它此刻仍在写入，之后可能被写回磁盘\n`
                                    + `· 别对“你正在对话的这个会话”这么做`,
                                )
                                : false;
                            if (!forced) return;
                            ({ status, payload } = await callReaper('delete', { ids: [sessionId], force: true }));
                        }
                        if (status === 200 && payload?.ok) {
                            const refreshed = await refreshSidebar(ctx);
                            if (!refreshed) window.alert('已移入回收站。若左栏仍显示该会话，刷新页面（⌘R）即可。');
                            return;
                        }
                        window.alert(`删除失败：${payload?.reason || payload?.error || `HTTP ${status}`}`);
                    } catch (error) {
                        window.alert(`删除失败：${String(error)}`);
                    }
                };
                return React.createElement(
                    'button',
                    {
                        type: 'button',
                        role: 'menuitem',
                        title: sessionId,
                        onClick,
                        onMouseEnter: () => setHover(true),
                        onMouseLeave: () => setHover(false),
                        style: {
                            display: 'block',
                            width: '100%',
                            textAlign: 'left',
                            padding: '6px 10px',
                            border: 0,
                            background: hover ? 'var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.06))' : 'none',
                            color: 'inherit',
                            font: 'inherit',
                            cursor: 'pointer',
                        },
                    },
                    '删除会话',
                );
            };
        }

        return {
            inject: ['slots'],
            apply(ctx) {
                const slots = ctx.get?.('slots') ?? ctx.slots;
                if (slots === undefined || typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
                    console.warn('[dsh-session-reaper] 宿主没有 slots 服务，会话行菜单项未注册。');
                    return;
                }
                try {
                    slots.inject(MENU_SLOT, () => slots.register(
                        { name: MENU_SLOT, id: 'session-reaper-delete', order: 450 },
                        makeMenuItem(ctx),
                    ));
                } catch (error) {
                    console.error('[dsh-session-reaper] 菜单项注册失败：', String(error));
                }
            },
        };
    },
});
