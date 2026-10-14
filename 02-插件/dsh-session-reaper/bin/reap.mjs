#!/usr/bin/env node
/**
 * dsh-session-reaper 的命令行入口 —— 不依赖 App、不依赖插槽，直接落盘。
 *
 * 用途：**删掉那些"在 App 里删不掉自己"的会话**（例如你正开着的那个对话）。
 * 宿主进程持有活会话时删文件会被重写，所以正确顺序是：先切走/退出 App，再跑这个。
 *
 * 用法（DSH_HOME 默认 ~/.dsh，可覆盖用于测试）：
 *   node bin/reap.mjs                  # 列出顶层会话（等价 /del）
 *   node bin/reap.mjs list --sub       # 连子代理子会话一起列
 *   node bin/reap.mjs 3                # 回收第 3 个
 *   node bin/reap.mjs 3 5 7 --hard     # 彻底删除（不可还原）
 *   node bin/reap.mjs title:<标题关键词>       # 按标题关键词
 *   node bin/reap.mjs id:session-f684  # 按 id 前缀
 *   node bin/reap.mjs sub --hard       # 彻底删除全部子代理子会话
 *   node bin/reap.mjs trash            # 看回收站
 *   node bin/reap.mjs restore <批次>     # 还原批次
 *   node bin/reap.mjs purge            # 清空回收站
 */
import { dshPaths, runReaper } from '../lib/reaper.js';

const APP_URL = 'http://127.0.0.1:19387/';

/** App 是否在跑（401 也算在跑：守门生效）。 */
async function appRunning() {
    try {
        await fetch(APP_URL, { signal: AbortSignal.timeout(800) });
        return true;
    } catch {
        return false;
    }
}

const argv = process.argv.slice(2);
const hard = argv.includes('--hard') || argv.includes('-f');
const showSub = argv.includes('--sub');
const tokens = argv.filter((a) => !a.startsWith('-'));
// `list` 是给人看的别名；`list --sub` 时直接列全部（不靠 /del 的过滤）
if (tokens[0] === 'list') {
    tokens.shift();
    if (showSub) tokens.push('sub');
}

const input = tokens.join(' ');
const p = dshPaths(process.env.DSH_HOME);
const isDelete = input !== '' && !['trash', 'purge', 'restore', 'help', '?'].includes(tokens[0] ?? '');

if (isDelete) {
    if (await appRunning()) {
        console.log('⚠️  检测到 Harness App 正在运行（127.0.0.1:19387 有响应）。');
        console.log('    如果你要删的会话正开着，宿主会在下次落盘时把它写回来 —— 建议先切走该会话，或直接退出 App 再跑。\n');
    }
    console.log(`即将${hard ? '**彻底删除**' : '回收'}：${input}${hard ? '' : '（进回收站，可 restore 还原）'}\n`);
}

console.log(runReaper(hard && input !== '' ? `${input} !` : input, { p }));
