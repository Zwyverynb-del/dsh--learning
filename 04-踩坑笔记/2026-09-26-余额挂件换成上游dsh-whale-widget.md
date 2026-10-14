> 本文件来自一份 DSH 学习包，路径与个人标识已脱敏；技术内容保持原样。

# 余额挂件：自写插件 → 上游 dsh-whale-widget

日期：2026-09-26 00:06（Asia/Shanghai）
触发：用户「计价的那个插件更新一下」→ 澄清「是显示 deepseek 余额的那个」→「你上 github 查」

## 结论

把工作台右下角的余额挂件从**自己写的 `dsh-whale-balance` v1.0.0**（手工放进
`~/.dsh/profiles/web/node_modules/`，靠 profile patch 显式 `insert` 挂载）换成
**上游 npm 插件 `dsh-whale-widget`**（GitHub：`MeteorNOX/DeepSeek-Balance-Whale-Widget`）。

装的是 **v0.3.11**，不是最新的 v0.3.14 —— 用户选择遵守本 profile 的 24 小时新包隔离策略。

| | 旧（自写） | 新（上游） |
|---|---|---|
| 包名 | `dsh-whale-balance` v1.0.0 | `dsh-whale-widget` ^0.3.11 |
| 挂载方式 | profile patch 里 `insert`（无 `dsh.bundle`） | 依赖 + 自带 `dsh.bundle.patch`，自动进 `dsh.profile.bundles` |
| 功能 | 余额数字 + 图片 + 拖动 + 点击刷新 | 余额、今日已用（按余额观测记账）、每轮真实 usage 消耗、峰谷定价、泡泡/音效/角色全自定义、多厂商余额与额度、余额预警、今日预算 |

## 为什么卡在 v0.3.11

pnpm 11 的供应链策略 `minimumReleaseAge: 1440`（24 小时）生效（记录在
`node_modules/.pnpm-workspace-state-v1.json`，`pnpm-workspace.yaml` 里只有例外清单
`minimumReleaseAgeExclude`：`dsh-context@0.53.2`、`dsh-univer-office@0.3.2`）。

- v0.3.14 发布于 2026-09-25T13:55:30Z = 09-25 21:55 +08 → 隔离期到 **09-26 21:55 +08**；
- 所以 `pnpm add dsh-whale-widget` 自动落到 24 小时以外最新的 **v0.3.11**（09-23 12:40Z 发布）。

用户三个选项里选了「装 0.3.11（合规）」。想要 0.3.12–0.3.14 的内容时，把版本加进
`pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 再 `add`，或等 09-26 21:55 之后
跑 `dsh plugin --profile web update dsh-whale-widget`。

v0.3.12–0.3.14 的要点（本轮主动放弃）：Electron 桌面端挂件不出现（#152/#153）、
网页预览压住时点不动（#147）、非回环 Host 被 403（#136 后续）、关插件后刷新导致桌面端
致命启动错误（#154，0.3.12 引入的回归）、无 API key 时改用 DSH 账号登录态读余额（#157）。
浏览器 + 127.0.0.1 场景下 0.3.11 已够用（含本机接口信任栅栏安全修复）。

## 改动清单

1. `dsh plugin --profile web add dsh-whale-widget@0.3.11`
   → `package.json` dependencies 增加 `dsh-whale-widget: ^0.3.11`，
   reconcile 自动把它**追加**到 `dsh.profile.bundles` 末尾（该包声明了 `dsh.bundle.patch`）。
2. `dsh plugin --profile web remove dsh-whale-balance`
   → 依赖、lockfile 条目、`node_modules/dsh-whale-balance/` 目录（含自写的 `lib/client.js`）一并清除。
3. `~/.dsh/profiles/web/cordis.patch.yml`：删掉 `id: whale-balance` 那段 `insert`，
   原地留注释说明**不得**再显式 insert（同一 id 两次 → `dsh web` 启动崩溃，与 2026-08-27 皮肤插件那条教训同源）。
4. 备份：`工作区/历史/备份快照/dsh-余额插件更新_20260925/`
   - `profiles-web/`（package.json / pnpm-lock.yaml / cordis.patch.yml / cordis.yml / pnpm-workspace.yaml）
   - `cordis.patch.yml.before-whale-widget`（改 patch 前的快照）
   - `plugin-backup/dsh-whale-balance/`（旧插件全量，含自定角色图 `lib/assets/DSniang02.png`）
   - `settings.yaml`、`workbench.db.bak`

## 验证（重启前）

- `dsh --profile web --dump-config` → 退出码 0，161 个 id **无重复**，
  `# == dsh-whale-widget` / `id: dsh-whale-widget` 在位，`whale-balance` 已消失。
- 裸 Node 加载：`import('dsh-whale-widget')` 成功，default 导出 `{name: 'whale-balance-widget', inject: ['webServer','credentials','connection'], apply}`。
- 该包**没有** dependencies/peerDependencies（自带 `lib/index.js` + `lib/accounting.mjs`，只用 node 内置模块），无需 semver 校验。
- 宿主没有 `connection.requestReject`（grep 全 `@deepseek-ai` 无命中）→ 0.3.11 按发布说明回落到插件自己的栅栏（只允许回环 + 拒绝跨站 + Origin 同源），本机 127.0.0.1 访问不受影响。

## 重启后要看的

- 右下角是否出现小鲸鱼；`/dsh-whale/widget.js` 是否 200；余额是否取到（插件接口路径与旧的
  `/dsh-whale/balance` 不同，新接口见其 `lib/index.js` 里的 `ctx.webServer` 注册）。
- 旧的自定角色图（DSniang02.png）**不会**自动迁移：新插件角色图存在它自己的图库里，
  需要的话在挂件菜单 → 角色/资源管理里重新上传
  `工作区/历史/备份快照/dsh-余额插件更新_20260925/plugin-backup/dsh-whale-balance/lib/assets/DSniang02.png`。
- 新插件的配置落在 `$DSH_HOME/.dshw-api.json`（厂商注册表，密钥仍走 DSH 凭据服务，不存明文）。

## 事故：重启把新服务一起带走了（用户报「工作台看不到知识库」）

00:07:38 排队重启确实执行了：杀掉旧 PID 69892，起了新 PID 6888 —— 但 `restart.log` 里
**没有「就绪」也没有「警告」**，`dsh-web.log` 里 00:07:38–00:13:29 一行都没有，端口空着，
直到 00:13:29 用户点桌面图标才又起来（PID 7030）。也就是说 **00:07:38–00:13:35 服务是死的**，
用户这时点开工作台 → 知识库，前端 fetch 打不到后端，列表自然全空 ——「看不到知识库里的内容」。

根因：重启脚本自己是被**旧 dsh web 托管的会话**里的 bash 拉起来的。旧服务一死，harness
把那个 bash 作业的**整个进程组**收掉；`nohup … & disown` 只挡 SIGHUP，挡不住组杀，
于是刚 fork 出来的 PID 6888 也被带走。

修法（已落地）：

- 新增 `系统/scripts/dsh/detach_run.py`：双 fork + `os.setsid()`，让执行体成为**新会话首进程**，
  与旧服务的进程组彻底脱钩（macOS 没有 `setsid` 命令）。
- 执行体拆成 `系统/scripts/dsh/_restart-dsh-web-payload.sh`；`restart-dsh-web.sh` 只负责排队，
  经 `nohup python3 detach_run.py <延迟> <执行体>` 启动。
- 验证：`bash -n` 两个脚本 + `detach_run.py` 语法 OK；实测脱离执行体 `PPID=1`、PGID 独立于调用方，
  调用方 shell 退出后仍写完标记文件。备份：`备份快照/dsh-余额插件更新_20260925/restart-dsh-web.sh.before-setsid`。

数据面核实（用 Safari AppleScript 在用户当前页实测）：

- `/api/workbench/knowledge` 服务端与**浏览器内** fetch 都是 200，`entries` 65 条；DB
  `~/.dsh/workbench/workbench.db` 表 `knowledge_entries` 65 行，最新一条 2026-09-25T15:47Z（当晚 23:47）。
- 点开「个人工作台 → 知识库」：列表按日期渲染 52 条可见项，点开条目正文完整（Markdown 正常）。
- 装错误收集器后重走「打开工作台 → 知识库 → 返回」：`errs: []`，无 JS 报错。
- 新挂件已生效：`window.__dshWhaleWidget === true`，body 下有 278 个 `dshw*` 节点，菜单层
  `opacity:0; pointer-events:none`（隐藏态），不遮挡工作台面板。

结论：知识库数据与页面都正常，用户看到的是**服务死掉那 6 分钟**的残影。

## 顺带记下的坑

- `dsh plugin add` 在后台作业里曾**卡住 5 分钟**（pnpm 子进程 FD 15 是 `NPOLICY`，CPU 只用了 3.7s），
  杀掉重跑后 545ms 完成。怀疑与沙箱策略 fd 有关，遇到就重跑，别傻等。
- pnpm 每次 add/remove 都报 `Packages: -88` —— 是清理指向 store 的陈旧软链，九个插件目录逐一核对后都在。
- macOS 没有 `timeout` 命令（`gtimeout` 才有），脚本里别用。
