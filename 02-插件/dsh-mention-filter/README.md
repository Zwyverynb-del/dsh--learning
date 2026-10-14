# dsh-mention-filter

`@` 引用下拉过滤：隐藏**已归档**会话与**子代理**子会话。

## 为什么有它

- **2026-09-21**：同一过滤做过一次，做法是**改 node_modules 里的宿主模块**
  （`@deepseek-ai/dsh-session-reference/lib/index.js::listCandidates`），
  补丁 + `.fayi-orig` 备份现在仍在 `~/.npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules/...`。
- **DSH 换成 App 版**（核心打进 `app.asar`）后那条路失效：
  asar 不可改（Electron 完整性校验），核心包也不在 profile 的 `node_modules` 里
  ⇒ 归档 / 子代理会话又回到 `@` 下拉。
- **2026-10-14**：改成**插件形态**。插件住在 profile 里，**升级不丢**，也不需要动 asar。

## 它做什么

包住 `sessionReferenceResolver.listCandidates`：

1. 先按原实现取候选（`limit × 8`，最多 500）；
2. 滤掉 `workspaceRegistry.archivedSessionIds` 里的会话；
3. 滤掉 `header.origin === "subagent"` 或 `delegationDepth > 0` 的会话（名单扫一次缓存 30s）；
4. 再截断到原 limit（**先滤后截**，否则垃圾会占满配额）。

全程 try/catch：归档表或会话表读不到就**放行**，绝不让 `@` 补全整体失效。

## 文件

| 文件 | 作用 |
|---|---|
| `lib/index.js` | 插件本体（`name` / `inject` / `apply`） |
| `lib/selftest.mjs` | 真值表探针：`node lib/selftest.mjs`（13 PASS，失败退出码 1） |
| `~/.dsh/logs/dsh-mention-filter.log` | 运行时日志：`PATCHED` / 每次 `candidates total= hidden= kept=` |

接线在 `~/.dsh/profiles/desktop/cordis.patch.yml`：

```yaml
- insert:
    - id: mention-filter
      name: dsh-mention-filter
```

**热加载**：2026-10-14 实测写入 patch.yml 后**无需重启**即 active（`include:mention-filter`）。

## 回退

1. 把 `cordis.patch.yml` 里那两行 `insert` 注释掉（或删掉 `id: mention-filter` 条目）；
2. 需要立刻生效就重启 App；`dsh-mention-filter` 目录可留在原处（不接线就不执行）。

## 验证口径（别只看"能跑"）

- `node lib/selftest.mjs` → 13 PASS / 0 FAIL；
- **探针会红**：把 `if (hidden.has(String(id))) continue;` 改成 `if (false) continue;`
  → 立刻 3 FAIL（证明这几条断言真的在测过滤）；
- 运行时：日志出现 `PATCHED listCandidates`，且用户打开一次 `@` 后出现
  `candidates total=… hidden=… kept=…` 行。
