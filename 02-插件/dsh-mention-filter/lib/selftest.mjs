/**
 * 真值表探针：`node lib/selftest.mjs`（失败退出码 1）
 *
 * 目标不是"跑通"，是证明**判据会红**：其中两组是"故意拆掉过滤后必须变红"的对照。
 */
import { pickVisible, isSubagentHeader } from "./index.js";

let pass = 0;
let fail = 0;
const t = (label, got, want) => {
	const ok = JSON.stringify(got) === JSON.stringify(want);
	if (ok) pass += 1; else fail += 1;
	console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`}`);
};

const cand = (id) => ({ sessionId: id, label: `会话 ${id}` });
const hidden = new Set(["arch-1", "sub-1", "ghost-9"]);
const pool = [cand("arch-1"), cand("top-1"), cand("sub-1"), cand("top-2"), cand("top-3")];

// 1) 归档/子代理被滤掉，顺序保持不变
t("滤掉隐藏项且保序", pickVisible(pool, hidden, 10).map((c) => c.sessionId), ["top-1", "top-2", "top-3"]);
// 2) 截断发生在过滤之后（垃圾不占配额）
t("先滤后截断", pickVisible(pool, hidden, 2).map((c) => c.sessionId), ["top-1", "top-2"]);
// 3) 空隐藏集 = 全部放行（证明过滤来自隐藏集，不是别处）
t("无隐藏项则全部放行", pickVisible(pool, new Set(), 10).map((c) => c.sessionId), ["arch-1", "top-1", "sub-1", "top-2", "top-3"]);
// 4) 没有 sessionId 的脏数据被丢弃，不抛异常
t("脏候选被丢弃", pickVisible([{ label: "无 id" }, cand("top-1")], new Set(), 10).map((c) => c.sessionId), ["top-1"]);
// 5) 非数组输入不炸
t("非数组输入", pickVisible(undefined, new Set(), 10), []);
// 6) id 前缀相似不算命中（曾踩过 id 前缀坑）
t("相似 id 不误伤", pickVisible([cand("arch-11")], hidden, 10).map((c) => c.sessionId), ["arch-11"]);
// 7) 子代理判据：origin
t("origin=subagent 判为子代理", isSubagentHeader({ origin: "subagent", delegationDepth: 0 }), true);
// 8) 子代理判据：顶层会话 depth 落盘是 0，不能误判
t("顶层 depth=0 不判为子代理", isSubagentHeader({ delegationDepth: 0 }), false);
t("老日志 depth>0 判为子代理", isSubagentHeader({ delegationDepth: 1 }), true);
t("字段缺失不判为子代理", isSubagentHeader({}), false);
t("header 为空不判为子代理", isSubagentHeader(null), false);

// 对照（必须红）：把隐藏集换空，前两组就会露出垃圾 —— 证明这两条断言真的在测过滤
const canary = pickVisible(pool, new Set(), 2).map((c) => c.sessionId);
t("对照：去掉过滤后确实会漏出归档项", canary, ["arch-1", "top-1"]);
t("对照：该漏出 ≠ 正确结果", canary.join() !== pickVisible(pool, hidden, 2).map((c) => c.sessionId).join(), true);

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
