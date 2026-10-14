/**
 * 插件入口：注册 `/del` 斜杠命令。
 *
 * 取舍（照抄 @dely0/dsh-personal-workbench 的做法，见其 lib/index.js:80-108）：
 * - 用宿主的 `ctx.commands.register`，**不自建 DOM 浮层** —— 宿主注册的命令本来就会进原生 `/` 菜单；
 * - 命令处理器**不把输入当消息发给模型**，只跑本地文件逻辑，回一条 UI 直接渲染的结果；
 * - `commands` 进 `inject`（必需前置），但真拿不到时**不静默**：打日志，命令只是不可用，插件不崩。
 */
import { makeSessionReaperRoutes } from './routes.js';
import { runReaper } from './reaper.js';

export const name = 'session-reaper';

/** `commands` 是必需前置：没有它命令注册根本不成立。`webServer` 是可选增强，走软探测。 */
export const inject = ['commands'];

function probeService(ctx, serviceName) {
    const getter = ctx?.get;
    if (typeof getter !== 'function') return undefined;
    try {
        return getter.call(ctx, serviceName);
    } catch {
        return undefined;
    }
}

/** `/del` 的命令定义。单独导出便于单测直接驱动 handler。 */
export function delCommandDefinition(p = undefined) {
    return {
        name: 'del',
        description: '列出并删除 Harness 会话（默认进回收站，可还原）',
        input: {
            hint: '空=列清单｜3 / 3 5 / 2-6 编号｜title:<关键词>｜id:<前缀>｜all｜trash｜restore <批次>｜purge；末尾加 ! 彻底删除',
        },
        handler: ({ agent, rawInput }) => {
            try {
                const currentSessionId = agent?.id ?? agent?.session?.header?.id ?? '';
                const text = runReaper(rawInput, p === undefined ? { currentSessionId } : { currentSessionId, p });
                return { kind: 'success', text };
            } catch (error) {
                return { kind: 'error', text: `会话清理失败：${error?.message ?? String(error)}` };
            }
        },
    };
}

export function apply(ctx) {
    registerCommand(ctx);
    registerRoutes(ctx);
}

/** 注册 `/del` 命令。 */
function registerCommand(ctx) {
    const commands = probeService(ctx, 'commands');
    if (commands === undefined || typeof commands.register !== 'function') {
        const notice = '[dsh-session-reaper] 未注册 /del 命令：宿主没有提供 commands 服务。';
        try {
            ctx?.logger?.warn?.(notice);
        } catch {
            /* 日志失败不影响加载 */
        }
        console.warn(notice);
        return;
    }
    const definition = delCommandDefinition();
    if (typeof ctx.effect === 'function') {
        ctx.effect(() => commands.register(definition), 'dsh-session-reaper: /del command');
        return;
    }
    commands.register(definition);
}

/** 路由装配：把 reaper 的路由挂到 webServer 上，返回一个卸载函数。 */
function installRoutes(ctx, webServer) {
    const routes = makeSessionReaperRoutes({
        liveSessionIds: () => {
            try {
                return (probeService(ctx, 'sessions')?.list?.() ?? []).map((session) => session?.id).filter((id) => typeof id === 'string');
            } catch {
                return [];
            }
        },
    });
    const disposers = routes.map((route) => webServer.register(route));
    return () => {
        for (const dispose of disposers) {
            try {
                dispose();
            } catch {
                /* 卸载失败不阻塞 */
            }
        }
    };
}

/**
 * 注册客户端菜单项要用的 HTTP 路由。
 *
 * ⚠️ **2026-10-10 修：不能再"同步软探测一次就完事"**。
 *
 * 旧写法 `ctx.get('webServer')` 在 `apply()` 里探一次，探不到就只 warn 一句返回。
 * 但 cordis 4 的 `get(name, strict = true)` 默认 **strict**：只有 **提供该服务的 fiber 已激活
 * （state === 2）** 才返回实例（见 cordis/lib/index.js 的 `_getImpl`）。插件 apply 跑的时候
 * webserver 往往还在 `listen()`（webserver 自己注释也写着"启动期间未认领的路径先给 404，
 * 等 owner 注册"）⇒ 探测恒为 `undefined` ⇒ **路由从不注册** ⇒ 前端「删除会话」打到 webserver
 * 兜底 404（响应体没有 `error` 字段，所以菜单弹的是「删除失败：HTTP 404」而不是插件的
 * 「not found: …」）。工作台插件没这问题，是因为它把 `webServer` 放进了 `inject`。
 *
 * 修法：用 **嵌套 `ctx.inject`** 等 webServer 就绪再装配 —— 它是子 fiber，**外层插件不 pending**，
 * 所以 `webServer` 真缺时 `/del` 命令照样可用（保住了当初不进 inject 的理由）。
 * 另外：成功也要打日志（旧写法只在失败时出声，导致这个 bug 静默了两周）。
 */
function registerRoutes(ctx) {
    if (typeof ctx.inject === 'function') {
        ctx.inject(['webServer'], (scope) => {
            const webServer = scope.webServer ?? probeService(scope, 'webServer');
            if (webServer === undefined || typeof webServer.register !== 'function') {
                console.warn('[dsh-session-reaper] webServer 服务不可用（已注入却拿不到）：会话行菜单项的删除接口不可用（/del 命令不受影响）。');
                return;
            }
            try {
                const dispose = installRoutes(scope, webServer);
                console.log('[dsh-session-reaper] 已注册 /api/session-reaper 路由：会话行「…」菜单的「删除会话」可用。');
                if (typeof scope.effect === 'function') {
                    scope.effect(() => dispose, 'dsh-session-reaper: routes');
                }
            } catch (error) {
                console.error('[dsh-session-reaper] 路由注册失败：', error);
            }
        });
        return;
    }

    // 老宿主兜底（没有 ctx.inject）：沿用一次性软探测。
    const webServer = probeService(ctx, 'webServer');
    if (webServer === undefined || typeof webServer.register !== 'function') {
        console.warn('[dsh-session-reaper] 宿主没有 webServer 服务：会话行菜单项的删除接口不可用（/del 命令不受影响）。');
        return;
    }
    const dispose = installRoutes(ctx, webServer);
    console.log('[dsh-session-reaper] 已注册 /api/session-reaper 路由（老宿主路径）。');
    if (typeof ctx.effect === 'function') {
        ctx.effect(() => dispose, 'dsh-session-reaper: routes');
    }
}
