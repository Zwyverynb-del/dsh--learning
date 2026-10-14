# dsh-session-reaper

DSH 会话清理插件（v0.2.0，两半都齐）：

- **客户端半侧**：会话行「…」菜单里多一条 **删除会话**（`sidebar.workspaces.session.menu.item`，order 450，紧跟官方"归档"后面）。
- **宿主半侧**：`/del` 斜杠命令 + loopback-only HTTP 路由 `/api/session-reaper/*`（真正落盘的删除逻辑在这里）。

删除默认进**回收站**（`~/.dsh/session-reaper/trash/<批次>/`），可还原；末尾加 `!` 才彻底删除。

## 为什么需要它

上游 `dsh-client-ui-workspace/README.zh.md` 自己写明：**没有 Session 删除与取消归档控件**——会话能归档，但没有删除入口。
本机实测更狠：App 自带的会话列表**没有过滤子代理子会话**（那条补丁只在命令行版 `dsh-session-reference` 里），
于是 2026-10-09 时左栏里有 **141 条子代理子会话**在挤着看，只有 9 条是真正的顶层会话。

## 一个会话在磁盘上的三份痕迹

| # | 路径 | 说明 |
|---|---|---|
| 1 | `~/.dsh/sessions/<转义工作区>/<会话id>/` | 会话正文（`session.v*.jsonl.zstd`） |
| 2 | `~/.dsh/storages/session_projcache/sessions/<id>.json` | 该会话的投影缓存，**标题在 `record.rows.title.val`**；`@` 引用与侧边栏标签读它 |
| 3 | `~/.dsh/storages/session_projcache.json` → `tables.sessions[<id>]` | 同一域的整份快照 |

**只删 (1) = 假删除**：目录没了、对话框还列着标题（2026-10-09 实测）。本插件三份一起处理。

> 归档名单 `~/.dsh/storages/workspace.json` 的 `global.archivedSessionIds` **故意不写**：
> 会话目录一旦不在，列表自然不出现；保留归档标记还能让"还原后状态 = 删除前状态"。
> （但注意：如果你把归档名单清空了，那么"归档过"的会话被还原后会立刻重新出现在左栏——所以**归档过的别还原**。）

## 命令用法

```
/del                          列出**顶层**会话（按最近活动倒序，编号只针对顶层）
/del 3     /del 3 5 7         回收编号 / 多个
/del 2-6                      回收区间
/del title:因子  /del id:session-f684   按标题关键词 / id 前缀
/del all                      回收全部顶层（当前会话永不删）
/del sub                      回收全部**子代理子会话**（左栏垃圾的主要来源）
/del 3!   /del all!   /del sub!          末尾加 ! = 彻底删除（不可还原）
/del trash                    看回收站（实际条数 / manifest 条数 / 体积）
/del restore <批次>            还原一个批次
/del purge                   清空回收站
```

编号来自最近一次 `/del` 的清单，有效期 2 小时。会话行菜单那条"删除会话"走的是同一条逻辑（单会话）。

## 分类的关键坑（踩过，已写成回归测试）

判"是不是子代理子会话"**不能直接取布尔**：

| 形态 | 含义 |
|---|---|
| `record.rows.subagent.val = {}` | **顶层会话**（空对象在 JS 里是 truthy！） |
| `record.rows.subagent.val = { identity: { mode, label } }` | 真子代理子会话 |

2026-10-09 就因为 `Boolean({}) === true` 把 150 个会话全判成子代理，误把 3 个顶层会话移进了回收站（已还原）。
`listSessions()` 现在按"非空对象"判，`test/reaper.test.mjs` 里有专门的回归用例。
另：会话日志里的权威字段是 header 的 `origin === 'subagent'`（zstd 压缩，读不到），投影缓存是可行的近似。

## HTTP 路由（客户端菜单项用）

```
GET  /api/session-reaper/state            列出会话 + 回收站
POST /api/session-reaper/delete           { ids: string[], hard?: boolean, force?: boolean }
POST /api/session-reaper/restore          { batch: string }
POST /api/session-reaper/purge            {}
```

- **回环围栏**：只接受 127.0.0.1 / ::1 且 Host/Origin 同源的请求（照抄工作台插件的 `isLoopbackRequest`）。
- **正在运行的会话拒绝删除**（默认 409），除非显式 `force: true` —— 用来挡住"把当前会话自己删了"。
  - ⚠️ **2026-10-14 补**："运行中"的口径是 `ctx.sessions.list()`（宿主**内存里**活着的会话），
    **不止"你正在打字的那个"**：在这个 App 进程里打开过的会话都会留在里面。所以行内菜单
    默认会一直撞 409（"切走"不保证释放）。现在菜单被 409 挡下时会**再弹一次确认**，用户点确定
    才带 `force: true` 重试 —— 默认仍然拒删，只是出口不再堵死。

### ⚠️ 2026-10-10 修：路由"注册时机"踩了 cordis 的 strict get（菜单报 `HTTP 404`）

**现象**：左栏会话行「…」菜单点「删除会话」→ 弹 `删除失败：HTTP 404`。

**为什么一眼能判定"请求没进插件"**：客户端失败文案是
`payload.reason || payload.error || "HTTP " + status`；插件自己的 404 一定带
`{"error":"not found: …"}`，会显示成「删除失败：not found: …」。出现**裸的 `HTTP 404`**
⇒ 响应体没有 `error` 字段 ⇒ 打到了 **webserver 的兜底 404**（它自己注释：启动期间未认领的路径先给 404，等 owner 注册）。

**根因**：旧代码在插件 `apply()` 里 **同步探测一次** `ctx.get('webServer')`，探不到就 warn 一句 return。
而 cordis 4 的 `get(name, strict = true)` 默认 **strict** —— 只有**提供该服务的 fiber 已激活
（`state === 2`）**才返回实例（`cordis/lib/index.js` 的 `_getImpl`）。插件 apply 时 webserver
往往还在 `listen()` ⇒ 探测恒为 `undefined` ⇒ **路由从不注册**。
（工作台插件没这问题：它把 `webServer` 放进了 `inject`，cordis 会等它就绪。）

**修法**：改用**嵌套 `ctx.inject(['webServer'], scope => …)`** 等就绪再装配。它是**子 fiber**，
外层插件不 pending ⇒ 保住了当初"不进 inject 是因为 webServer 可选、缺了不能让 `/del` 一起废"的理由。
另外**成功也打日志**（旧写法只在失败时出声，这个 bug 因此静默了）。

**回归测试**：`test/routes-registration.test.mjs`（用真 cordis 造"provide 后还要 await 才激活"的假 webServer）
- ① 同步探测在该时刻**确实探空**（把机制钉死，防止有人改回同步探测）
- ② 修好的 `apply()` 在服务激活后**成功注册** `/api/session-reaper` 前缀路由
- ③ webServer **真缺失**时插件不崩、`/del` **仍注册**（初衷不丢）

> 时序类 bug 的教训：**"探测不到就跳过"这种软失败必须同时打成功日志**，否则它会安静地错很久。

## 命令行（当 App 里删不掉自己时用）

`/del` 命令只排除**当前会话**；行内菜单默认**删不掉"运行中"的会话**（宿主持有活会话，删了会被写回；
插件先拒 409，再让用户二次确认后强制删）。要绕开 App 内的活会话或批量删，用 CLI：

```bash
node bin/reap.mjs                                    # 列顶层会话
node bin/reap.mjs list --sub                         # 连子代理一起列
node bin/reap.mjs "id:session-f6847ba8" sub --hard   # 彻底删该会话 + 它名下全部子代理
node bin/reap.mjs title:<标题关键词>                        # 按标题（默认进回收站）
node bin/reap.mjs trash | restore <批次> | purge
```

- 脚本自己检测 App 是否在跑并给出警告：**App 运行时删"正开着的会话"会在下次落盘时被写回**，正确顺序是先切走或退出 App。
- 支持 `DSH_HOME` 覆盖，便于用假 home 做测试。待办实例见 `待删-<标题关键词>主对话.md`。

## 安装 / 卸载

装（本机实测的可行路径）：

```bash
# 1) profile 配置备份（照《DSH 升级仪式》第一步）
cp ~/.dsh/profiles/desktop/{package.json,cordis.patch.yml,cordis.yml,pnpm-lock.yaml,pnpm-workspace.yaml} <备份目录>/
# 2) package.json：dependencies 加 file: 依赖 + dsh.profile.bundles 末尾加包名
# 3) node_modules 放符号链接
ln -s "<工作区>/系统/插件/dsh-session-reaper" ~/.dsh/profiles/desktop/node_modules/dsh-session-reaper
```

⚠️ **`dsh plugin --profile desktop add …` 会被拒绝**：CLI 原话 `error: profile "desktop" is managed exclusively by the Electron application`。
桌面 profile 只能手工 link（上面三步）或用 App 自带的插件管理界面。**`cordis.yml` 是组装产物，不要手改。**

卸载：删掉符号链接 + 回滚 package.json（仓库里有 `<工作区>/系统/备份/profile-20261009-装reaper/回滚说明.md`）。

> ⚠️ **2026-10-09 实测纠正：profile 里那份其实不是符号链接，是一份拷贝。**
> `~/.dsh/profiles/desktop/node_modules/dsh-session-reaper/` 是独立目录（inode 与源不同、只含 `package.json#files` 里列的
> `lib/`+`cordis.patch.yml`+`README.md`，没有 `bin/`/`test/`/`.command`）＝ pnpm 按 `files` 物化出来的副本。
> **后果：改工作区源码不会影响 App。** 每次改完必须同步：
> ```bash
> cp -R "<工作区>/系统/插件/dsh-session-reaper/lib/." \
>       "$HOME/.dsh/profiles/desktop/node_modules/dsh-session-reaper/lib/"
> ```
> 想一劳永逸，可把该目录换成指向源目录的符号链接（`rm -rf` 那份副本 + `ln -s`），代价是下次 `pnpm install` 可能又物化成副本。

**宿主插件在启动时加载 → 装完必须重启 DeepSeek Harness App**，`/del` 与菜单项才会出现。

## 左栏归档可见性一次性复位（2026-10-09 加，`lib/client.js` 顶部）

**需求**：用户要「把归档会话隐藏起来」。官方视图选项是三态 —— 隐藏已归档（**默认**）/ 全部对话（显示已归档）/ 仅显示已归档；
状态由客户端 store 持久化在 localStorage 键 **`dsh.workspace.view.v5`** 的 `archivedFilter` 字段
（实现见 `@deepseek-ai/dsh-client-store` 的 `attachPersistence`：建 store 时读一次，此后每次状态变更写回）。
2026-10-09 实测该值停在 `"show"` ⇒ 左栏里归档会话与正常会话混排。

**脚本装载时的动作**（`lib/client.js` 里那段 `hideArchivedOnce()`）：

- 非 `default` ⇒ 就地改写成 `"default"`，并在 **0 / 500 / 2000ms** 三个检查点确认
  （躲开「store 已把旧值 hydrate 进内存、稍后又写回 localStorage」的时序竞争）；
- 读到 `default` ⇒ 写哨兵 **`fayi.hideArchivedReset.v1`** 并收手 —— **刻意不锁死**：
  你之后在视图选项里主动选"显示已归档"不会被抢回去（本插件的清理流程正需要看归档会话）；
- 全程 try/catch：复位失败只 `console.warn`，绝不阻断菜单项注册。

**回退**：`localStorage.removeItem('fayi.hideArchivedReset.v1')` ⇒ 下次装载再跑一次；彻底取消 = 删掉 `lib/client.js` 顶部那段。
**验证**：`node --check lib/client.js` + 一份 localStorage 打桩真值表自测（show→default / default 保持 / 无键 / 被写回 show 后仍复位 / 其它字段保留，5/5 PASS）。

⚠️ **生效时机**：这是**浏览器半侧**代码。改完先刷新页面（⌘R）；没生效说明宿主把客户端插件在启动时打包了 ⇒ 重启 App。
⚠️ 注意与官方行为的关系：**真正决定当前这一帧显示什么的是 store 的内存态**，本复位负责把它持久化的值掰回来 ——
所以最坏情况是"这一次刷新还看得见，下一次起看不见"；要立刻消失，用视图选项手动选「隐藏已归档」。

## 开发

```bash
node --test test/reaper.test.mjs   # 11 个用例：分类/列/回收/还原/彻底删/清空/语法/当前会话保护/回环围栏/路由
```

`lib/reaper.js` 不依赖 cordis（只跟磁盘打交道，可单测）；`lib/routes.js` 是宿主 HTTP 层；`lib/index.js` 只做 cordis 接线
（`commands` 硬注入、`webServer` 软探测——可选服务绝不写进 `inject`，否则缺一个就整个插件 pending）。
`lib/client.js` 是浏览器半侧（`window.__ModuleLoader__.load` + `ctx.slots.inject/register`）。
