/**
 * 单测：用**假 DSH_HOME**（临时目录）造出会话目录 + 投影缓存 + 整份快照，
 * 跑一遍列清单 → 回收 → 还原 → 清空回收站 → HTTP 路由，断言磁盘真实状态。
 *
 * 跑法：node --test test/reaper.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { deleteSessions, dshPaths, formatListing, listSessions, listTrash, purgeTrash, restoreBatch, runReaper } from '../lib/reaper.js';
import { isLoopbackRequest, makeSessionReaperRoutes } from '../lib/routes.js';

function writeSession(p, workspace, id, title, { subagent = 'empty', bytes = 512 } = {}) {
    mkdirSync(join(p.sessions, workspace, id), { recursive: true });
    writeFileSync(join(p.sessions, workspace, id, 'session.v4.jsonl.zstd'), 'x'.repeat(bytes));
    const rows = { title: { val: title } };
    // 'empty' = 顶层会话的真实形态（`{}`，JS 里 truthy —— 曾经的误判就在这里）；
    // 'child' = 真子代理（带 identity）
    if (subagent === 'child') rows.subagent = { val: { identity: { mode: 'continuable', label: 'child' } } };
    else if (subagent === 'empty') rows.subagent = { val: {} };
    writeFileSync(join(p.projcacheDir, `${id}.json`), JSON.stringify({ version: 7, record: { rows } }));
}

function fixture() {
    const home = mkdtempSync(join(tmpdir(), 'reaper-'));
    const p = dshPaths(home);
    mkdirSync(p.projcacheDir, { recursive: true });
    writeSession(p, '--ws-A--', 'session-aaa', '某研究主题', { bytes: 2048 });
    writeSession(p, '--ws-A--', 'session-bbb', '<标题关键词>第一条到第十六条', { bytes: 1024 });
    writeSession(p, '--ws-B--', 'ccc', '无主会话', { bytes: 512 });
    writeSession(p, '--ws-A--', 'sub-111', '你是主 Agent 派出的子代理', { subagent: 'child', bytes: 256 });
    // 固定 mtime，让"最近活动倒序"可断言：aaa 最新 > bbb > ccc > sub
    const base = Date.now() / 1000;
    utimesSync(join(p.sessions, '--ws-A--', 'session-aaa', 'session.v4.jsonl.zstd'), base, base);
    utimesSync(join(p.sessions, '--ws-A--', 'session-bbb', 'session.v4.jsonl.zstd'), base - 60, base - 60);
    utimesSync(join(p.sessions, '--ws-B--', 'ccc', 'session.v4.jsonl.zstd'), base - 120, base - 120);
    utimesSync(join(p.sessions, '--ws-A--', 'sub-111', 'session.v4.jsonl.zstd'), base - 180, base - 180);
    writeFileSync(
        p.projcacheAgg,
        `${JSON.stringify({ unit: { name: 'session_projcache' }, tables: { sessions: { 'session-aaa': { a: 1 }, 'session-bbb': { b: 1 }, ccc: { c: 1 }, 'sub-111': { s: 1 } } } }, null, 1)}\n`,
    );
    return { home, p };
}

test('listSessions 读到标题并标记子代理（空 subagent.val 必须判成顶层）', () => {
    const { home, p } = fixture();
    try {
        const items = listSessions(p);
        assert.equal(items.length, 4);
        assert.equal(items.filter((s) => s.subagent).length, 1);
        assert.equal(items.find((s) => s.id === 'session-aaa').subagent, false, 'subagent.val = {} 不是子代理');
        assert.equal(items.find((s) => s.id === 'sub-111').subagent, true, '带 identity 的才是子代理');
        assert.deepEqual(new Set(items.map((s) => s.title)), new Set(['某研究主题', '<标题关键词>第一条到第十六条', '无主会话', '你是主 Agent 派出的子代理']));
        const listing = formatListing(items.filter((s) => !s.subagent), { subagentCount: 1 });
        assert.match(listing, /共 3 个顶层会话/);
        assert.match(listing, /另有 1 个\*\*子代理子会话\*\*/);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('默认走回收站：目录与投影缓存都移走，快照行被摘掉', () => {
    const { home, p } = fixture();
    try {
        const r = deleteSessions(p, ['session-aaa']);
        assert.deepEqual(r.moved, ['session-aaa']);
        assert.equal(existsSync(join(p.sessions, '--ws-A--', 'session-aaa')), false);
        assert.equal(existsSync(join(p.projcacheDir, 'session-aaa.json')), false);
        const agg = JSON.parse(readFileSync(p.projcacheAgg, 'utf8'));
        assert.equal('session-aaa' in agg.tables.sessions, false);
        assert.equal('session-bbb' in agg.tables.sessions, true);
        const trash = listTrash(p);
        assert.equal(trash.length, 1);
        assert.equal(trash[0].count, 1);
        assert.equal(existsSync(join(trash[0].dir, 'sessions', '--ws-A--', 'session-aaa')), true);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('还原：目录、投影缓存、快照行都回来', () => {
    const { home, p } = fixture();
    try {
        const r = deleteSessions(p, ['session-aaa']);
        const out = restoreBatch(p, r.ts);
        assert.deepEqual(out.restored, ['session-aaa']);
        assert.equal(existsSync(join(p.sessions, '--ws-A--', 'session-aaa', 'session.v4.jsonl.zstd')), true);
        assert.equal(existsSync(join(p.projcacheDir, 'session-aaa.json')), true);
        const agg = JSON.parse(readFileSync(p.projcacheAgg, 'utf8'));
        assert.deepEqual(agg.tables.sessions['session-aaa'], { a: 1 });
        // count 是"实际还在回收站里的目录数"，declared 是 manifest 条数：还原后目录走了、manifest 还在
        assert.equal(listTrash(p)[0].count, 0);
        assert.equal(listTrash(p)[0].declared, 1);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('彻底删除不可还原，清空回收站', () => {
    const { home, p } = fixture();
    try {
        const r = deleteSessions(p, ['session-bbb'], { hard: true });
        assert.deepEqual(r.moved, ['session-bbb']);
        assert.equal(existsSync(join(p.sessions, '--ws-A--', 'session-bbb')), false);
        assert.equal(listTrash(p).length, 0);
        assert.equal(purgeTrash(p).batches, 0);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('runReaper 语法：列清单不含子代理 → 编号删除 → 过期编号报错 → title 匹配', () => {
    const { home, p } = fixture();
    try {
        const listing = runReaper('', { currentSessionId: 'session-bbb', p });
        assert.match(listing, /共 2 个顶层会话/);
        assert.doesNotMatch(listing, /<标题关键词>第一条到第十六条/);

        const byIndex = runReaper('1', { currentSessionId: 'session-bbb', p });
        assert.match(byIndex, /移入回收站/);

        const expired = runReaper('1', { currentSessionId: 'session-bbb', p, now: Date.now() + 5 * 60 * 60 * 1000 });
        assert.match(expired, /编号已失效|没有可删除的目标/);

        const byTitle = runReaper('title:无主', { currentSessionId: 'session-bbb', p });
        assert.match(byTitle, /移入回收站/);
        assert.equal(existsSync(join(p.sessions, '--ws-B--', 'ccc')), false);

        const nothing = runReaper('title:不存在的东西', { currentSessionId: 'session-bbb', p });
        assert.match(nothing, /没有可删除的目标/);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('/del sub 只回收子代理子会话', () => {
    const { home, p } = fixture();
    try {
        const out = runReaper('sub', { currentSessionId: 'session-bbb', p });
        assert.match(out, /移入回收站/);
        assert.equal(existsSync(join(p.sessions, '--ws-A--', 'sub-111')), false);
        assert.equal(existsSync(join(p.sessions, '--ws-A--', 'session-aaa')), true, '顶层会话不动');
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('/del all 不含当前会话，也不吃子代理', () => {
    const { home, p } = fixture();
    try {
        const out = runReaper('all', { currentSessionId: 'session-aaa', p });
        assert.match(out, /移入回收站/);
        assert.equal(existsSync(join(p.sessions, '--ws-A--', 'session-aaa')), true, '当前会话必须留着');
        assert.equal(existsSync(join(p.sessions, '--ws-A--', 'session-bbb')), false);
        assert.equal(existsSync(join(p.sessions, '--ws-A--', 'sub-111')), true, '子代理要显式 /del sub');
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

// ---------- HTTP 路由（客户端菜单项走的通道）----------

function fakeReq({ method = 'POST', url = '/api/session-reaper/delete', body, remoteAddress = '127.0.0.1', host = '127.0.0.1:19387', headers = {} } = {}) {
    const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    return {
        method,
        url,
        headers: { host, 'content-type': 'application/json', ...headers },
        socket: { remoteAddress },
        async *[Symbol.asyncIterator]() {
            for (const chunk of payload) yield chunk;
        },
    };
}

function fakeRes() {
    const state = { status: 0, body: undefined };
    return {
        writeHead(status) {
            state.status = status;
        },
        end(text) {
            try {
                state.body = JSON.parse(text);
            } catch {
                state.body = text;
            }
        },
        get state() {
            return state;
        },
    };
}

test('回环围栏：非本机来源直接 403', async () => {
    const { home, p } = fixture();
    try {
        const [route] = makeSessionReaperRoutes({ p });
        const req = fakeReq({ remoteAddress: '10.0.0.5', body: { ids: ['session-aaa'] } });
        assert.equal(isLoopbackRequest(req), false);
        const res = fakeRes();
        await route.handler(req, res);
        assert.equal(res.state.status, 403);
        assert.equal(existsSync(join(p.sessions, '--ws-A--', 'session-aaa')), true);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('路由 delete：正常删除并回执', async () => {
    const { home, p } = fixture();
    try {
        const [route] = makeSessionReaperRoutes({ p, liveSessionIds: () => [] });
        const res = fakeRes();
        await route.handler(fakeReq({ body: { ids: ['session-aaa'] } }), res);
        assert.equal(res.state.status, 200);
        assert.deepEqual(res.state.body.moved, ['session-aaa']);
        assert.equal(existsSync(join(p.sessions, '--ws-A--', 'session-aaa')), false);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('路由 delete：拒绝正在运行的会话（默认保护当前会话）', async () => {
    const { home, p } = fixture();
    try {
        const [route] = makeSessionReaperRoutes({ p, liveSessionIds: () => ['session-f6847ba8-bdd3-4f4f-b958-914eb31167f4'] });
        const res = fakeRes();
        await route.handler(fakeReq({ body: { ids: ['session-f6847ba8-bdd3-4f4f-b958-914eb31167f4'] } }), res);
        assert.equal(res.state.status, 409);
        assert.equal(res.state.body.ok, false);
        const forced = fakeRes();
        await route.handler(fakeReq({ url: '/api/session-reaper/delete', body: { ids: ['session-f6847ba8-bdd3-4f4f-b958-914eb31167f4'], force: true } }), forced);
        assert.equal(forced.state.status, 200);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('路由 state：返回会话清单与回收站', async () => {
    const { home, p } = fixture();
    try {
        deleteSessions(p, ['ccc']);
        const [route] = makeSessionReaperRoutes({ p });
        const res = fakeRes();
        await route.handler(fakeReq({ method: 'GET', url: '/api/session-reaper/state' }), res);
        assert.equal(res.state.status, 200);
        assert.equal(res.state.body.sessions.length, 3);
        assert.equal(res.state.body.trash.length, 1);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
