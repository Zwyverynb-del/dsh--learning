/**
 * 宿主侧 HTTP 路由：给客户端菜单项（lib/client.js）提供"删除会话"的落盘入口。
 *
 * 契约照抄 @dely0/dsh-personal-workbench 的做法：
 * - `ctx.webServer.register({ kind: 'prefix', path, handler })`
 * - **回环围栏**：只接受 127.0.0.1 / ::1 且 Host/Origin 同源的请求
 * - 端点：
 *   - `GET  /api/session-reaper/state`            列出可删会话 + 回收站批次
 *   - `POST /api/session-reaper/delete`           `{ ids: string[], hard?: boolean, force?: boolean }`
 *   - `POST /api/session-reaper/restore`          `{ batch: string }`
 *   - `POST /api/session-reaper/purge`            清空回收站
 *
 * 安全约定：**正在运行的会话（宿主内存里 live 的）一律拒绝删除**，除非显式 `force: true`——
 * 主要用来挡住"把当前会话自己删了"。
 */
import { deleteSessions, dshPaths, listSessions, listTrash, purgeTrash, restoreBatch } from './reaper.js';

export const PREFIX = '/api/session-reaper';

/** 只接受回环请求（与工作台插件同一套围栏）。 */
export function isLoopbackRequest(req) {
    const address = req.socket?.remoteAddress;
    if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') return false;
    const host = req.headers?.host;
    if (typeof host !== 'string') return false;
    let url;
    try {
        url = new URL(`http://${host}`);
    } catch {
        return false;
    }
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost' && url.hostname !== '[::1]') return false;
    if (req.headers['sec-fetch-site'] === 'cross-site') return false;
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    try {
        return new URL(origin).host === url.host;
    } catch {
        return false;
    }
}

function writeJson(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
}

async function readJsonBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (chunks.length === 0) return {};
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        return undefined;
    }
}

function segmentOf(req) {
    try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        return url.pathname.slice(PREFIX.length).replace(/^\/+|\/+$/g, '');
    } catch {
        return '';
    }
}

/**
 * @param {object} deps
 * @param {() => Iterable<string>} [deps.liveSessionIds] 宿主内存里正在运行的会话 id（用于保护当前会话）
 */
export function makeSessionReaperRoutes({ p = dshPaths(), liveSessionIds = () => [] } = {}) {
    return [
        {
            kind: 'prefix',
            path: PREFIX,
            handler: async (req, res) => {
                if (!isLoopbackRequest(req)) return writeJson(res, 403, { error: 'forbidden: loopback-only' });
                const rest = segmentOf(req);
                const method = req.method ?? 'GET';

                if (rest === 'state' && method === 'GET') {
                    const items = listSessions(p);
                    return writeJson(res, 200, {
                        ok: true,
                        sessions: items.map((s) => ({
                            id: s.id,
                            title: s.title,
                            subagent: s.subagent,
                            blank: s.blank,
                            mtime: s.mtime,
                            size: s.size,
                            hasProjcache: s.hasProjcache,
                        })),
                        trash: listTrash(p),
                    });
                }

                if (rest === 'delete' && method === 'POST') {
                    const body = await readJsonBody(req);
                    if (body === undefined) return writeJson(res, 400, { error: 'invalid JSON body' });
                    const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === 'string' && x !== '') : [];
                    if (ids.length === 0) return writeJson(res, 400, { error: 'ids must be a non-empty string array' });
                    const live = new Set(liveSessionIds());
                    const refused = body.force === true ? [] : ids.filter((id) => live.has(id));
                    const target = [...new Set(ids)].filter((id) => !refused.includes(id));
                    if (target.length === 0) {
                        return writeJson(res, 409, {
                            ok: false,
                            error: 'refused',
                            refused,
                            reason: '该会话正在运行（可能是当前打开的会话）。先切走/关掉它，或传 force:true。',
                        });
                    }
                    const r = deleteSessions(p, target, { hard: body.hard === true });
                    return writeJson(res, 200, {
                        ok: true,
                        hard: r.hard,
                        ts: r.ts,
                        moved: r.moved,
                        refused,
                        missing: r.missing,
                        errors: r.errors,
                    });
                }

                if (rest === 'restore' && method === 'POST') {
                    const body = await readJsonBody(req);
                    if (body === undefined) return writeJson(res, 400, { error: 'invalid JSON body' });
                    if (typeof body.batch !== 'string' || body.batch === '') return writeJson(res, 400, { error: 'batch is required' });
                    try {
                        const r = restoreBatch(p, body.batch);
                        return writeJson(res, 200, { ok: true, ...r });
                    } catch (error) {
                        return writeJson(res, 404, { ok: false, error: error?.message ?? String(error) });
                    }
                }

                if (rest === 'purge' && method === 'POST') {
                    const r = purgeTrash(p);
                    return writeJson(res, 200, { ok: true, ...r });
                }

                return writeJson(res, 404, { error: `not found: ${rest || '/'}` });
            },
        },
    ];
}
