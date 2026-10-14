/**
 * 回归测试：**插件在 `apply()` 里同步探测 `webServer` 会探空 ⇒ 路由永不注册**。
 *
 * 背景（2026-10-10 修的真实 bug）：左栏「…」菜单的「删除会话」报 `删除失败：HTTP 404`。
 * 根因不是路由代码写错，而是**注册时机**：
 *   - cordis 4 的 `ctx.get(name, strict = true)` 默认 strict = **只返回 fiber 已激活(state===2)的服务**
 *     （见 cordis/lib/index.js `_getImpl`）；
 *   - 插件 `apply()` 跑的时候，webserver 往往还在 `listen()`（webserver 自己的注释也写着
 *     "启动期间未认领的路径先给 404，等 owner 注册"）⇒ 同步探测恒为 `undefined`；
 *   - 旧代码探测失败只 `console.warn` 一句就 return ⇒ **路由从不注册** ⇒ 请求打到 webserver
 *     兜底 404（响应体没有 `error` 字段，所以菜单弹的是「HTTP 404」而不是插件的「not found: …」）。
 *
 * 本测试用**真实 cordis** 复现这个时序：造一个"provide 之后还要 await 才激活"的假 webServer，
 * 断言：
 *   ① 同步探测在那一刻**确实拿不到**服务（把 bug 机制钉住，防止有人改回同步探测）；
 *   ② 修好的 `apply()` 在该服务激活后**成功注册** `/api/session-reaper` 前缀路由。
 *
 * 跑法：node --test test/routes-registration.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { apply as reaperApply, inject as reaperInject, name as reaperName } from '../lib/index.js';
import { PREFIX } from '../lib/routes.js';

/**
 * 真 cordis 从宿主侧取（插件自己只有 peerDependency，不装副本）。
 * 依次尝试：环境变量 → profile 的 node_modules → 旧 npm 全局装 → 从 App 包解出来的那份。
 * 4.0.2 与 4.0.4 的 `get(name, strict = true)` 语义一致（已逐行核对），所以任一都算数。
 */
const CORDIS_CANDIDATES = [
    process.env.DSH_CORDIS_DIR && join(process.env.DSH_CORDIS_DIR, 'lib/index.js'),
    '~/.dsh/profiles/desktop/node_modules/@deepseek-ai/cordis/lib/index.js',
    '~/.npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/cordis/lib/index.js',
    '/tmp/dsh020/dsh/node_modules/@deepseek-ai/cordis/lib/index.js',
].filter(Boolean);

async function loadCordis() {
    for (const path of CORDIS_CANDIDATES) {
        if (existsSync(path)) return import(path);
    }
    throw new Error(`找不到 cordis。可用 DSH_CORDIS_DIR 指定；已试过：\n  ${CORDIS_CANDIDATES.join('\n  ')}`);
}

/** 造一个假 webServer：provide 之后**故意 await 一拍**，模拟真实 webserver 的 listen()。 */
function fakeWebServerPlugin(registrations, { activationDelayMs = 50 } = {}) {
    return {
        name: 'fake-web-server',
        apply(ctx) {
            ctx.provide('webServer', {
                register(route) {
                    registrations.push(route);
                    return () => {};
                },
            });
            return new Promise((resolve) => setTimeout(resolve, activationDelayMs));
        },
    };
}

test('同步探测在服务未激活时探空 —— 这就是旧代码失败的原因', async () => {
    const { Context } = await loadCordis();
    const ctx = new Context();
    const registrations = [];
    ctx.plugin(fakeWebServerPlugin(registrations, { activationDelayMs: 80 }));

    // 关键：**立刻**同步探测，模拟插件 apply() 那一刻
    const probed = ctx.get('webServer');
    assert.equal(probed, undefined, 'strict 模式下未激活的服务必须拿不到 —— 若这里变成对象，说明 cordis 语义变了，本测试的假设要重审');

    await new Promise((r) => setTimeout(r, 200));
    assert.ok(ctx.get('webServer'), '等服务激活后，同一个 ctx.get 就能拿到了');
});

test('修好的 apply() 等 webServer 就绪后成功注册前缀路由', async () => {
    const { Context } = await loadCordis();
    const ctx = new Context();
    const registrations = [];

    // commands 是插件的必需前置（inject: ['commands']），给个假的让它能 apply
    ctx.provide('commands', { register: () => () => {} });
    ctx.plugin(fakeWebServerPlugin(registrations, { activationDelayMs: 50 }));

    // 故意**紧跟**着加载 reaper —— 复现"webserver 还在 listen 时插件就 apply"的时序
    ctx.plugin({ name: reaperName, inject: reaperInject, apply: reaperApply });

    await new Promise((r) => setTimeout(r, 300));

    const paths = registrations.map((r) => r.path);
    assert.ok(
        paths.includes(PREFIX),
        `应注册 ${PREFIX} 前缀路由；实际注册了 ${JSON.stringify(paths)}`,
    );
    const route = registrations.find((r) => r.path === PREFIX);
    assert.equal(route.kind, 'prefix');
    assert.equal(typeof route.handler, 'function');
});

test('webServer 真缺失时：插件不崩、/del 命令仍注册（不进 inject 的初衷要保住）', async () => {
    const { Context } = await loadCordis();
    const ctx = new Context();
    const commands = [];
    ctx.provide('commands', { register: (def) => { commands.push(def); return () => {}; } });

    ctx.plugin({ name: reaperName, inject: reaperInject, apply: reaperApply });
    await new Promise((r) => setTimeout(r, 200));

    assert.deepEqual(commands.map((c) => c.name), ['del'], '没有 webServer 时 /del 仍必须注册上');
});
