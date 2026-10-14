#!/usr/bin/env python3
"""DSH loader 条目 id 体检 —— 专治「同一 id 出现两次 → 启动崩溃 / 前台挂载错乱」。

背景（2026-10-09 实测事故）：
  桌面 profile 的 `cordis.patch.yml` 被追加了 4 行皮肤条目，其中 `ui-skin-maid-atelier`
  出现 **3 次** ⇒ 前台表现 = 「个人工作台的东西直接在主界面上展示」（插件挂载点错乱），
  重启 App 后恢复正常。同一坑 2026-08-27 已有记录：「同一 id 出现两次 → dsh web 启动崩溃」。
  触发者疑为皮肤市场插件（`.dsh-skin-market/state.json`）重写禁用名单时的重复追加。

查什么：
  1. 每个 patch 文件**内部**是否有重复 id（致命）；
  2. 跨文件重复（home 级 vs profile 级）只报提示 —— 实测这种叠加能正常启动，
     因为两层都是"按 id 覆盖"，不是重复 insert；但值得你知道。

用法：
  python3 系统/scripts/dsh/check-loader-ids.py            # 体检（有重复 → 退出码 1）
  python3 系统/scripts/dsh/check-loader-ids.py --selftest # 植入探针：证明这检查真会红

回退 = 删掉本文件（它只读，不改任何配置）。
"""

from __future__ import annotations

import os
import re
import sys
import tempfile

try:
    import yaml  # type: ignore
except ImportError:  # pragma: no cover
    print("需要 pyyaml：python3 -m pip install pyyaml")
    sys.exit(2)

PATCH_FILES = [
    ("home", os.path.expanduser("~/.dsh/cordis.patch.yml")),
    ("desktop", os.path.expanduser("~/.dsh/profiles/desktop/cordis.patch.yml")),
    ("web", os.path.expanduser("~/.dsh/profiles/web/cordis.patch.yml")),
]


def ids_in(path: str) -> list[str]:
    """读出 patch 文件里每个顶层条目的 id（保序，含重复）。"""
    with open(path, encoding="utf-8") as fh:
        doc = yaml.safe_load(fh.read())
    if doc is None:
        return []
    if not isinstance(doc, list):
        raise ValueError(f"{path}: 顶层不是 YAML 数组（patch 层必须是数组）")
    ids = []
    for entry in doc:
        if isinstance(entry, dict) and "id" in entry:
            ids.append(str(entry["id"]))
    return ids


def check(files=None) -> tuple[int, bool]:
    """返回 (退出码, 是否有致命重复)。files 可注入假数据做自测。"""
    files = files if files is not None else PATCH_FILES
    fatal = False
    seen_across: dict[str, list[str]] = {}
    for label, path in files:
        if not os.path.exists(path):
            print(f"[skip] {label}: 不存在 {path}")
            continue
        try:
            ids = ids_in(path)
        except Exception as exc:  # 解析失败也算问题，但不判致命（可能只是空文件）
            print(f"[warn] {label}: 解析失败 — {exc}")
            continue
        dupes = sorted({i for i in ids if ids.count(i) > 1})
        if dupes:
            fatal = True
            print(f"[FAIL] {label}: {path}")
            for i in dupes:
                print(f"        ❌ id 重复 ×{ids.count(i)}: {i}")
        else:
            print(f"[ok]   {label}: {len(ids)} 条条目，id 全唯一")
        for i in ids:
            seen_across.setdefault(i, []).append(label)
    cross = {i: labels for i, labels in seen_across.items() if len(labels) > 1}
    if cross:
        print("[note] 跨层同名（实测可正常启动，仅提示）: "
              + ", ".join(f"{i}({'/'.join(labels)})" for i, labels in sorted(cross.items())))
    return (1 if fatal else 0), fatal


def selftest() -> int:
    """植入探针：造一份含重复 id 的 patch，断言体检确实会红。

    纪律出处：2026-10-08「新增检查必须证明它能失败，否则等于没加」。
    """
    ok = True
    with tempfile.TemporaryDirectory() as tmp:
        bad = os.path.join(tmp, "bad.patch.yml")
        with open(bad, "w", encoding="utf-8") as fh:
            fh.write("- id: a\n  disabled: false\n- id: b\n  disabled: true\n- id: a\n  disabled: false\n")
        print("── 探针 1：含重复 id 的文件，期望 FAIL(1) ──")
        code, fatal = check([("probe", bad)])
        if code != 1 or not fatal:
            print(f"   ❌ 探针失败：退出码 {code}，fatal={fatal}（检查没红 = 等于没加）")
            ok = False
        else:
            print("   ✅ 如预期报红")

        good = os.path.join(tmp, "good.patch.yml")
        with open(good, "w", encoding="utf-8") as fh:
            fh.write("- id: a\n  disabled: false\n- id: b\n  disabled: true\n")
        print("── 探针 2：id 唯一的文件，期望 PASS(0) ──")
        code, fatal = check([("probe", good)])
        if code != 0 or fatal:
            print(f"   ❌ 探针失败：退出码 {code}，fatal={fatal}")
            ok = False
        else:
            print("   ✅ 如预期通过")

        print("── 探针 3：真实文件 ──")
        check()
    print("\n自测结果：" + ("全部通过" if ok else "有失败"))
    return 0 if ok else 1


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        sys.exit(selftest())
    code, _ = check()
    if code:
        print("\n修法：把重复条目删到只剩一条（保留首次出现的那个），然后**重启 App**。")
        print("     去重前先备份，例如：cp cordis.patch.yml /tmp/cordis.patch.yml.bak-$(date +%Y%m%d-%H%M)")
    sys.exit(code)
