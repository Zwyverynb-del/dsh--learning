# DSH 学习包

一份 DeepSeek Harness（DSH）的**配置 + 插件 + 技能 + 踩坑笔记**合集，用于学习与复刻。
不是教程的替代品，而是"一个真实在用的配置长什么样"的样本。

> **只用于学习**：不含任何商用授权、不含个人数据、不含密钥、不含皮肤（皮肤属个人审美，已按作者要求排除）。
> 详见 [使用与许可.md](使用与许可.md)。

---

## 这个包里有什么

| 目录 | 内容 |
|---|---|
| `01-配置/` | profile 的 `package.json`（插件清单）与 `cordis.patch.yml`（配置补丁），附逐条说明 |
| `02-插件/` | 两个可自写的插件源码：`@` 引用下拉过滤、会话清理（含测试） |
| `03-技能/` | 两张 teammate 角色卡 + 5 个技能骨架 + 怎么写自己的 skill |
| `04-踩坑笔记/` | 4 篇真实事故记录：重复 loader id 把界面挂崩、`@` 下拉混进归档会话、余额挂件换上游、App 版补丁该往哪打 |
| `05-脚本/` | `check-loader-ids.py`：启动前体检 profile 里有没有重复 loader id |
| `06-自检/` | `check-privacy.sh`：发布前扫一遍密钥/个人路径/个人数据（**并自证"会红"**） |

---

## 快速开始

```bash
# 1) 找到你的 profile 目录（通常是 desktop 或 web）
ls ~/.dsh/profiles/

# 2) 抄配置：把 01-配置/ 的 package.json 与 cordis.patch.yml 对照着改成你的
#    ⚠️ 别整份覆盖：package.json 里的依赖版本、cordis.patch.yml 里的时区/模型都要按你自己的来

# 3) 装第三方插件（清单见 02-插件/第三方插件清单.md），在你的 profile 目录里：
cd ~/.dsh/profiles/<你的 profile>
pnpm add @dely0/dsh-personal-workbench dsh-context dsh-library dsh-file-convert dsh-univer-office

# 4) 装本包自带的两个插件（本地包，用软链接即可）
ln -s "$PWD/../DSH学习包/02-插件/dsh-mention-filter" node_modules/dsh-mention-filter

# 5) 体检 —— 每次改完 cordis.patch.yml 都跑一次
python3 ../DSH学习包/05-脚本/check-loader-ids.py --selftest
```

重启 DSH 后生效。**注意**：profile 的 `cordis.patch.yml` 是"启动时读一次"的，改完要重启；
但**新增一个 profile 插件可以热加载**（见 `04-踩坑笔记/2026-10-14-...`）。

---

## 三条最值钱的经验（都在笔记里展开）

1. **同一个 loader id 全文件只能出现一次。** 重复会让 App 启动崩溃，或者更阴的——把插件挂到主界面上，
   看起来像"某个功能崩了"。体检脚本就是为这条写的。
2. **skill 写了不触发 = 没写。** 三个 skill 连续几周 0 次调用，病根不是内容没用，而是 `description`
   里写的是行业词（"日更、涨粉"），而用户嘴上说的是"今天发什么"。**触发词要抄用户的原话。**
3. **过滤要放在截断之前。** 候选列表默认只取前 50 条，先取 50 再过滤，垃圾早把配额占满了。

---

## 发布前自检

```bash
bash 06-自检/check-privacy.sh . --selftest
```

它会扫密钥、凭据、绝对家目录、个人标识、以及"压根不该出现的个人数据文件"，
然后**往临时副本里植入一个假密钥，验证自己真的会红**。退出码 0 才建议分享。

---

## 致谢

- DSH 本体与官方插件：DeepSeek。
- 第三方插件：见 `02-插件/第三方插件清单.md`，版权与许可归各自作者。
- 本包中的自写插件与笔记：MIT（可自由用于学习；商用请自行确认各依赖的许可）。
