/**
 * dsh-mention-filter —— @ 引用下拉过滤（已归档 / 子代理会话）
 *
 * 背景：2026-09-21 的补丁是**改 node_modules 里的宿主模块**
 * （`dsh-session-reference/lib/index.js::listCandidates`）。
 * DSH 换成 App 版（核心打进 app.asar）后那条路失效：asar 不可改（完整性校验），
 * 核心包也不在 profile 的 node_modules 里 —— 于是归档/子代理会话又回到 @ 下拉。
 *
 * 本插件是同一过滤逻辑的**插件形态**：包住 `sessionReferenceResolver.listCandidates`，
 * 把「已归档（workspaceRegistry.archivedSessionIds）」与
 * 「子代理（header.origin === "subagent" 或 delegationDepth > 0）」的候选滤掉。
 * 住在 profile 里 ⇒ 升级不丢。
 *
 * 纪律：全程 try/catch —— 过滤是锦上添花，绝不能让 @ 补全整体失效。
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const name = "mention-filter";
export const inject = ["sessionReferenceResolver"];

const LOG_PATH = join(homedir(), ".dsh", "logs", "dsh-mention-filter.log");
const DEFAULT_LIMIT = 50;      // 与宿主 DEFAULT_CANDIDATE_LIMIT 一致
const OVERSAMPLE = 8;          // 先多取，滤完再截断（否则垃圾占满配额）
const HARD_CAP = 500;
const SUBAGENT_TTL_MS = 30_000; // 子代理名单扫描结果缓存 30s（@ 是逐键触发）

function log(line) {
	try {
		mkdirSync(dirname(LOG_PATH), { recursive: true });
		appendFileSync(LOG_PATH, `${new Date().toISOString()} ${line}\n`);
	} catch {
		/* 日志失败不影响主功能 */
	}
}

/** 纯函数：按隐藏集合过滤并截断（selftest 直接测它） */
export function pickVisible(candidates, hidden, limit) {
	const out = [];
	if (!Array.isArray(candidates)) return out;
	for (const candidate of candidates) {
		const id = candidate?.sessionId;
		if (id === undefined || id === null) continue;
		if (hidden.has(String(id))) continue;
		out.push(candidate);
		if (out.length >= limit) break;
	}
	return out;
}

/** 纯函数：会话 header 是否属于子代理子会话 */
export function isSubagentHeader(header) {
	if (header === undefined || header === null) return false;
	if (header.origin === "subagent") return true;
	return typeof header.delegationDepth === "number" && header.delegationDepth > 0;
}

export function apply(ctx) {
	const resolver = ctx.get("sessionReferenceResolver");
	if (resolver === undefined || typeof resolver.listCandidates !== "function") {
		log("SKIP: sessionReferenceResolver 不可用");
		return;
	}
	if (resolver.__dshMentionFilterPatched === true) {
		log("SKIP: 已打过补丁");
		return;
	}

	const original = resolver.listCandidates.bind(resolver);
	let subagentCache = { at: 0, ids: new Set() };

	const archivedIds = () => {
		const ids = new Set();
		try {
			const registry = ctx.get("workspaceRegistry");
			const list = registry?.archivedSessionIds;
			if (Array.isArray(list)) for (const id of list) ids.add(String(id));
		} catch (error) {
			log(`WARN 归档表读取失败（放行）: ${error?.message}`);
		}
		return ids;
	};

	const subagentIds = async (signal) => {
		if (Date.now() - subagentCache.at < SUBAGENT_TTL_MS) return subagentCache.ids;
		const ids = new Set();
		try {
			const query = ctx.get("sessionQuery");
			const records = typeof query?.listSessions === "function" ? await query.listSessions(signal) : [];
			for (const record of records ?? []) if (isSubagentHeader(record?.header)) ids.add(String(record.header.id));
			subagentCache = { at: Date.now(), ids };
		} catch (error) {
			log(`WARN 子代理扫描失败（放行）: ${error?.message}`);
		}
		return subagentCache.ids;
	};

	resolver.listCandidates = async function mentionFilteredListCandidates(agent, query = "", limit, signal) {
		const effective = Number.isSafeInteger(limit) && limit > 0 ? limit : DEFAULT_LIMIT;
		const hidden = archivedIds();
		for (const id of await subagentIds(signal)) hidden.add(id);
		const wide = Math.min(Math.max(effective * OVERSAMPLE, 80), HARD_CAP);
		const all = await original(agent, query, wide, signal);
		const kept = pickVisible(all, hidden, effective);
		log(`candidates total=${all.length} hidden=${hidden.size} kept=${kept.length} limit=${effective}`);
		return kept;
	};
	resolver.__dshMentionFilterPatched = true;
	log("PATCHED listCandidates");
}
