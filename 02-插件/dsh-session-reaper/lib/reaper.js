/**
 * dsh-session-reaper 的核心逻辑。
 *
 * 这一层**不依赖 cordis / DSH 内部服务**，只跟磁盘打交道，便于单测：
 * 一个 Harness 会话在磁盘上由三部分组成 ——
 *
 *   1. `~/.dsh/sessions/<转义工作区目录>/<会话id>/`        ← 会话正文（session.v*.jsonl.zstd）
 *   2. `~/.dsh/storages/session_projcache/sessions/<id>.json` ← 该会话的投影缓存（**标题就在里面**，
 *      `@` 引用对话框与侧边栏显示的标签就读它）
 *   3. `~/.dsh/storages/session_projcache.json` → `tables.sessions[<id>]` ← 同一域的整份快照
 *
 * 只删 (1) 而不动 (2)(3)，会出现"目录没了但对话框还列着标题"的假删除（2026-10-09 实测踩到）。
 *
 * 默认行为是**回收**（移动到 `~/.dsh/session-reaper/trash/<批次>/`，可还原），
 * 只有显式写 `!` 才是彻底删除。写 `workspace.json` 的归档名单**故意不做**：
 * 会话目录一旦不在，列表自然不出现；保留归档标记还能让还原后的状态跟删除前一致。
 */
import {
    cpSync,
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** 默认列表有效期：过期后编号不再可用，需要重新 `/del` 列一遍。 */
export const LIST_TTL_MS = 2 * 60 * 60 * 1000;
/** 列表默认展示条数（编号针对**全部**会话，只是不全打印）。 */
export const LIST_LIMIT = 30;

/** 解析出本机 DSH 的相关路径。 */
export function dshPaths(dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')) {
    const stateDir = join(dshHome, 'session-reaper');
    return {
        dshHome,
        sessions: join(dshHome, 'sessions'),
        projcacheDir: join(dshHome, 'storages', 'session_projcache', 'sessions'),
        projcacheAgg: join(dshHome, 'storages', 'session_projcache.json'),
        stateDir,
        trashDir: join(stateDir, 'trash'),
        lastListFile: join(stateDir, 'last-list.json'),
    };
}

function safeReaddir(dir) {
    try {
        return readdirSync(dir);
    } catch {
        return [];
    }
}

function isDir(p) {
    try {
        return statSync(p).isDirectory();
    } catch {
        return false;
    }
}

function humanSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0';
    if (bytes < 1024) return `${bytes}B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)}KB`;
    return `${(bytes / 1048576).toFixed(1)}MB`;
}

function stamp(date = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

function shortTime(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 读单会话投影缓存里的标题 + 类型标记（读不到就空串/false，绝不抛）。
 *
 * ⚠️ 判子代理**必须判"非空对象"**：顶层会话的 `subagent.val` 是 `{}`（空对象），
 * 而 JS 里 `Boolean({}) === true` —— 2026-10-09 就因为直接取布尔把 150 个会话
 * 全判成子代理，误把 6 个顶层会话移进了回收站（已还原）。
 * 真子代理的形态：`{ identity: { mode: 'continuable', label: '…' } }`。
 */
export function readMeta(p, id) {
    try {
        const doc = JSON.parse(readFileSync(join(p.projcacheDir, `${id}.json`), 'utf8'));
        const rows = doc?.record?.rows ?? {};
        const title = typeof rows?.title?.val === 'string' ? rows.title.val : '';
        const rawSub = rows?.subagent?.val;
        const subagent = Boolean(rawSub) && typeof rawSub === 'object' && Object.keys(rawSub).length > 0;
        const blank = Boolean(rows?.sessionListMetadata?.val?.blank);
        return { title, subagent, blank };
    } catch {
        return { title: '', subagent: false, blank: false };
    }
}

/** 兼容旧调用：只要标题。 */
export function readTitle(p, id) {
    return readMeta(p, id).title;
}

/** 扫描磁盘上的全部会话，按最近活动倒序。 */
export function listSessions(p) {
    const out = [];
    for (const ws of safeReaddir(p.sessions)) {
        const wsDir = join(p.sessions, ws);
        if (!isDir(wsDir)) continue;
        for (const id of safeReaddir(wsDir)) {
            const dir = join(wsDir, id);
            if (!isDir(dir)) continue;
            let mtime = 0;
            let size = 0;
            for (const f of safeReaddir(dir)) {
                try {
                    const st = statSync(join(dir, f));
                    mtime = Math.max(mtime, st.mtimeMs);
                    size += st.size;
                } catch {
                    /* 忽略读不到的条目 */
                }
            }
            out.push({
                id,
                dir,
                workspace: ws,
                mtime,
                size,
                ...(() => {
                    const meta = readMeta(p, id);
                    return { title: meta.title, subagent: meta.subagent, blank: meta.blank };
                })(),
                hasProjcache: existsSync(join(p.projcacheDir, `${id}.json`)),
            });
        }
    }
    out.sort((a, b) => b.mtime - a.mtime || a.id.localeCompare(b.id));
    return out;
}

/** 渲染编号清单（编号针对传入数组的**完整**下标，只是按 limit 截断打印）。 */
export function formatListing(items, { limit = LIST_LIMIT, currentSessionId = '', subagentCount = 0 } = {}) {
    const lines = [
        `共 ${items.length} 个顶层会话${currentSessionId ? `（不含当前会话 ${currentSessionId.slice(0, 18)}…）` : ''}，按最近活动倒序：`,
        '',
    ];
    if (items.length === 0) {
        lines.push('（没有可清理的顶层会话）');
    } else {
        const width = String(items.length).length;
        for (let i = 0; i < Math.min(items.length, limit); i += 1) {
            const s = items[i];
            const idx = String(i + 1).padStart(width, ' ');
            const title = s.title === '' ? '(无标题)' : s.title;
            const short = title.length > 38 ? `${title.slice(0, 38)}…` : title;
            lines.push(`${idx}. ${shortTime(s.mtime)}  ${humanSize(s.size).padStart(7)}  ${short}`);
        }
        if (items.length > limit) lines.push(`…（其余 ${items.length - limit} 个未列出，仍可用编号或 title:<关键词> 指定）`);
    }
    if (subagentCount > 0) {
        lines.push(
            '',
            `另有 ${subagentCount} 个**子代理子会话**（委派给子代理的内部执行日志，界面左栏却会显示出来）：`,
            '  /del sub   全部回收（可还原）      /del sub!  彻底删除',
        );
    }
    lines.push(
        '',
        '删除（默认进回收站，可还原）：/del 3  或  /del 3 5 7  或  /del 2-6  或  /del title:<标题关键词>',
        '彻底删除（不可还原）：在上面任意写法后加 ! —— 例如 /del 3! 或 /del all!',
        '其他：/del all 回收全部顶层会话 · /del sub 全部子代理子会话 · /del trash 看回收站 · /del restore <批次> 还原 · /del purge 清空回收站',
    );
    return lines.join('\n');
}

function readJson(file) {
    try {
        return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        return undefined;
    }
}

function writeJsonLike(file, doc, sample) {
    const pretty = typeof sample === 'string' && sample.includes('\n');
    const text = pretty ? JSON.stringify(doc, null, 1) : JSON.stringify(doc);
    writeFileSync(file, sample !== undefined && sample.endsWith('\n') ? `${text}\n` : text, 'utf8');
}

/** 把某会话的整份会话域快照（`session_projcache.json`）里的行摘掉，摘下来的行存进 manifest 供还原。 */
function pruneAggregate(p, ids, manifest) {
    let raw;
    try {
        raw = readFileSync(p.projcacheAgg, 'utf8');
    } catch {
        return;
    }
    const doc = (() => {
        try {
            return JSON.parse(raw);
        } catch {
            return undefined;
        }
    })();
    const sessions = doc?.tables?.sessions;
    if (sessions === undefined || sessions === null || typeof sessions !== 'object') return;
    const removed = {};
    for (const id of ids) {
        if (Object.prototype.hasOwnProperty.call(sessions, id)) {
            removed[id] = sessions[id];
            delete sessions[id];
        }
    }
    if (Object.keys(removed).length === 0) return;
    manifest.aggregateRows = removed;
    writeJsonLike(p.projcacheAgg, doc, raw);
}

function movePath(from, to) {
    mkdirSync(dirname(to), { recursive: true });
    try {
        renameSync(from, to);
    } catch {
        cpSync(from, to, { recursive: true });
        rmSync(from, { recursive: true, force: true });
    }
}

function readLastList(p) {
    const doc = readJson(p.lastListFile);
    if (doc === undefined || !Array.isArray(doc.ids)) return undefined;
    return doc;
}

function idsFromArg(token, last, { top, subs }) {
    if (token === 'all') return top.map((s) => s.id);
    if (token === 'sub') return subs.map((s) => s.id);
    const range = /^(\d+)-(\d+)$/.exec(token);
    if (range !== null) {
        if (last === undefined) throw new Error('编号已失效：请先运行 /del 列一遍会话');
        const lo = Number(range[1]);
        const hi = Number(range[2]);
        const out = [];
        for (let i = Math.min(lo, hi); i <= Math.max(lo, hi); i += 1) out.push(indexToId(i, last));
        return out;
    }
    if (/^\d+$/.test(token)) {
        if (last === undefined) throw new Error('编号已失效：请先运行 /del 列一遍会话');
        return [indexToId(Number(token), last)];
    }
    const pool = [...top, ...subs];
    if (token.startsWith('id:')) {
        const prefix = token.slice(3).toLowerCase();
        return pool.filter((s) => s.id.toLowerCase().startsWith(prefix)).map((s) => s.id);
    }
    const needle = (token.startsWith('title:') ? token.slice(6) : token).toLowerCase();
    return pool.filter((s) => s.title.toLowerCase().includes(needle)).map((s) => s.id);
}

function indexToId(index, last) {
    if (!Number.isInteger(index) || index < 1 || index > last.ids.length) {
        throw new Error(`编号 ${index} 超出范围（1-${last.ids.length}）`);
    }
    return last.ids[index - 1];
}

/**
 * 回收或彻底删除若干会话。
 * @returns `{ ts, batch, moved, missing, errors, hard }`
 */
export function deleteSessions(p, ids, { hard = false } = {}) {
    const byId = new Map(listSessions(p).map((s) => [s.id, s]));
    const ts = stamp();
    const batch = join(p.trashDir, ts);
    const manifest = { at: new Date().toISOString(), hard, sessions: [], projcache: [] };
    const result = { ts, batch, hard, moved: [], missing: [], errors: [] };

    for (const id of ids) {
        const s = byId.get(id);
        if (s === undefined) {
            result.missing.push(id);
            continue;
        }
        try {
            if (hard) {
                rmSync(s.dir, { recursive: true, force: true });
                rmSync(join(p.projcacheDir, `${id}.json`), { force: true });
            } else {
                const dest = join(batch, 'sessions', s.workspace, id);
                movePath(s.dir, dest);
                const pc = join(p.projcacheDir, `${id}.json`);
                if (existsSync(pc)) {
                    const pcDest = join(batch, 'projcache', `${id}.json`);
                    movePath(pc, pcDest);
                    manifest.projcache.push({ id, to: pcDest });
                }
                manifest.sessions.push({ id, title: s.title, workspace: s.workspace, from: s.dir, to: dest });
            }
            result.moved.push(id);
        } catch (error) {
            result.errors.push(`${id}: ${error?.message ?? String(error)}`);
        }
    }

    pruneAggregate(p, result.moved, manifest);
    if (!hard && result.moved.length > 0) {
        mkdirSync(batch, { recursive: true });
        writeFileSync(join(batch, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    }
    return result;
}

/** 列出回收站里的批次（count = **实际还在回收站里的会话目录数**，不是 manifest 条数）。 */
export function listTrash(p) {
    return safeReaddir(p.trashDir)
        .filter((name) => isDir(join(p.trashDir, name)))
        .map((name) => {
            const dir = join(p.trashDir, name);
            const manifest = readJson(join(dir, 'manifest.json'));
            let size = 0;
            const walk = (d) => {
                for (const f of safeReaddir(d)) {
                    const full = join(d, f);
                    if (isDir(full)) walk(full);
                    else {
                        try {
                            size += statSync(full).size;
                        } catch {
                            /* ignore */
                        }
                    }
                }
            };
            walk(dir);
            // 只数 `sessions/<工作区>/<会话id>` 这一层：还原过的条目会从目录里消失，manifest 不会。
            let count = 0;
            for (const ws of safeReaddir(join(dir, 'sessions'))) {
                for (const id of safeReaddir(join(dir, 'sessions', ws))) {
                    if (isDir(join(dir, 'sessions', ws, id))) count += 1;
                }
            }
            return {
                batch: name,
                dir,
                count,
                declared: Array.isArray(manifest?.sessions) ? manifest.sessions.length : 0,
                size,
            };
        })
        .sort((a, b) => b.batch.localeCompare(a.batch));
}

/** 还原一个批次（把会话目录与投影缓存搬回原位，并回填整份快照里的行）。
 *
 * @param {object} [opts]
 * @param {(id: string) => boolean} [opts.only] 只还原满足条件的条目（用于"误删后挑着还原"）
 */
export function restoreBatch(p, batch, { only } = {}) {
    const dir = join(p.trashDir, batch);
    const manifest = readJson(join(dir, 'manifest.json'));
    if (manifest === undefined) throw new Error(`找不到批次 ${batch} 的 manifest.json`);
    const restored = [];
    const skipped = [];
    const entries = (manifest.sessions ?? []).filter((entry) => (typeof only === 'function' ? only(entry.id) : true));
    for (const entry of entries) {
        if (existsSync(entry.from)) {
            skipped.push(`${entry.id}（原位已存在，未覆盖）`);
            continue;
        }
        movePath(entry.to, entry.from);
        restored.push(entry.id);
    }
    const restoredSet = new Set(restored);
    for (const entry of manifest.projcache ?? []) {
        if (!restoredSet.has(entry.id)) continue; // 只回填真正还原了的会话，避免"目录还在回收站、缓存却回来了"
        if (!existsSync(entry.to)) continue;
        const dest = join(p.projcacheDir, `${entry.id}.json`);
        if (existsSync(dest)) continue;
        movePath(entry.to, dest);
    }
    // 回填整份快照（同样只回填已还原的）
    if (manifest.aggregateRows !== undefined && Object.keys(manifest.aggregateRows).length > 0) {
        let raw;
        try {
            raw = readFileSync(p.projcacheAgg, 'utf8');
        } catch {
            raw = undefined;
        }
        if (raw !== undefined) {
            try {
                const doc = JSON.parse(raw);
                doc.tables ??= {};
                doc.tables.sessions ??= {};
                for (const [id, row] of Object.entries(manifest.aggregateRows)) {
                    if (!restoredSet.has(id)) continue;
                    if (!Object.prototype.hasOwnProperty.call(doc.tables.sessions, id)) doc.tables.sessions[id] = row;
                }
                writeJsonLike(p.projcacheAgg, doc, raw);
            } catch {
                /* 快照坏了就只还原文件，不回填 */
            }
        }
    }
    return { restored, skipped };
}

/** 清空回收站（不可还原）。 */
export function purgeTrash(p) {
    const batches = listTrash(p);
    let size = 0;
    for (const b of batches) size += b.size;
    rmSync(p.trashDir, { recursive: true, force: true });
    return { batches: batches.length, size };
}

/**
 * `/del` 的语法与编排。返回给 UI 直接渲染的文本；用户输入问题用 ⚠️ 前缀表达，不抛异常。
 */
export function runReaper(rawInput, { currentSessionId = '', p = dshPaths(), now = Date.now() } = {}) {
    const raw = String(rawInput ?? '').trim();
    const hard = /!\s*$/.test(raw) || raw.split(/\s+/).some((t) => t.endsWith('!'));
    const tokens = raw
        .split(/\s+/)
        .flatMap((t) => t.split(','))
        .map((t) => (t.endsWith('!') ? t.slice(0, -1) : t))
        .filter((t) => t !== '');

    const all = listSessions(p).filter((s) => s.id !== currentSessionId);
    const top = all.filter((s) => !s.subagent && !s.blank);
    const subs = all.filter((s) => s.subagent || s.blank);
    const byId = new Map(all.map((s) => [s.id, s]));

    if (tokens.length === 0) {
        mkdirSync(p.stateDir, { recursive: true });
        writeFileSync(
            p.lastListFile,
            `${JSON.stringify({ at: new Date(now).toISOString(), currentSessionId, ids: top.map((s) => s.id) }, null, 1)}\n`,
            'utf8',
        );
        return formatListing(top, { currentSessionId, subagentCount: subs.length });
    }

    const head = tokens[0].toLowerCase();
    if (head === 'help' || head === '?') return formatListing(top, { currentSessionId, subagentCount: subs.length });

    if (head === 'trash') {
        const batches = listTrash(p);
        if (batches.length === 0) return '回收站是空的。';
        return [
            `回收站有 ${batches.length} 个批次（共 ${humanSize(batches.reduce((n, b) => n + b.size, 0))}）：`,
            ...batches.map((b) => `  ${b.batch}  ${b.count} 个会话  ${humanSize(b.size)}`),
            '',
            '还原：/del restore <批次>   彻底清空：/del purge',
        ].join('\n');
    }

    if (head === 'purge') {
        const { batches, size } = purgeTrash(p);
        return `回收站已清空：${batches} 个批次、${humanSize(size)}，**不可还原**。`;
    }

    if (head === 'restore') {
        const batch = tokens[1];
        if (batch === undefined) {
            const batches = listTrash(p);
            return batches.length === 0
                ? '回收站是空的，没有可还原的批次。'
                : `请指定批次：${batches.map((b) => b.batch).join('、')}`;
        }
        const { restored, skipped } = restoreBatch(p, batch);
        const lines = [`批次 ${batch}：已还原 ${restored.length} 个会话。`];
        if (skipped.length > 0) lines.push(`跳过 ${skipped.length} 个：${skipped.join('；')}`);
        lines.push('提示：还原的会话要等宿主重新扫描（刷新页面或重启 App）才会回到列表。');
        return lines.join('\n');
    }

    const last = readLastList(p);
    const fresh = last !== undefined && now - Date.parse(last.at) <= LIST_TTL_MS ? last : undefined;

    const ids = [];
    const problems = [];
    for (const token of tokens) {
        try {
            const got = idsFromArg(token, fresh, { top, subs });
            if (got.length === 0) problems.push(`“${token}”没有匹配到任何会话`);
            else ids.push(...got);
        } catch (error) {
            problems.push(error?.message ?? String(error));
        }
    }
    const unique = [...new Set(ids)].filter((id) => id !== currentSessionId);
    if (unique.length === 0) {
        return [`⚠️ 没有可删除的目标。`, ...problems.map((x) => `  - ${x}`), '', '先运行 /del 看编号清单。'].join('\n');
    }

    const r = deleteSessions(p, unique, { hard });
    const lines = [];
    lines.push(hard
        ? `已**彻底删除** ${r.moved.length} 个会话（不可还原）。`
        : `已把 ${r.moved.length} 个会话移入回收站（可还原）：批次 ${r.ts}`);
    if (!hard) {
        for (const id of r.moved.slice(0, 10)) {
            const s = byId.get(id);
            lines.push(`  · ${s?.title || '(无标题)'}  [${id.slice(0, 18)}…]`);
        }
        if (r.moved.length > 10) lines.push(`  · …其余 ${r.moved.length - 10} 个`);
        lines.push('', `还原：/del restore ${r.ts}   彻底删除：/del purge`);
    }
    if (r.missing.length > 0) lines.push('', `未找到（可能已被删）：${r.missing.join('、')}`);
    if (r.errors.length > 0) lines.push('', `失败 ${r.errors.length} 个：`, ...r.errors.map((x) => `  - ${x}`));
    if (problems.length > 0) lines.push('', '另有未处理项：', ...problems.map((x) => `  - ${x}`));
    lines.push('', '提示：磁盘清掉后对话框通常立刻不再列出；若仍显示，刷新页面或重启 App（运行中的宿主可能仍持有内存里的旧列表）。');
    return lines.join('\n');
}
