#!/bin/bash
# 发布前自检：这个包里**不许**出现密钥、凭据、个人路径、个人数据。
# 用法： bash check-privacy.sh [要检查的目录，默认本包根目录] [--selftest]
# 退出码：0 = 干净；1 = 命中（**会红才是好检查**）
#
# 两个自己踩过的坑，写在这里免得别人再踩：
#   ① 检查脚本**会扫到自己**（它里面写着要搜的模式）→ 所以 scan 必须 --exclude 自己；
#   ② `set -o pipefail` + `grep -q` 组合会假失败：grep 一命中就关管道，上游吃 SIGPIPE，
#      管道状态变成 141 → 明明抓到了却判"没抓到"。所以先取输出再判，不要直接 `| grep -q`。

set -uo pipefail
SELF="$(basename "$0")"
TARGET="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
WANT_SELFTEST="${2:-}"
HITS=0

say() { printf '%s\n' "$*"; }

scan() { # $1=标签 $2=正则
  local label="$1" pattern="$2" out n
  out=$(grep -rInE --exclude-dir=.git --exclude-dir=node_modules --exclude="$SELF" -- "$pattern" "$TARGET" 2>/dev/null)
  if [ -n "$out" ]; then
    n=$(printf '%s\n' "$out" | wc -l | tr -d ' ')
    say "❌ [$label] 命中 $n 处："
    printf '%s\n' "$out" | head -20
    HITS=$((HITS + n))
  else
    say "✅ [$label] 干净"
  fi
}

say "检查目录：$TARGET"
say "────────────────────────────────────────"

# 1) 密钥 / 凭据（模式拆开写，避免脚本自身成为命中源）
scan "密钥与凭据" 'sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{12,}|BEGIN [A-Z ]*PRIVATE KEY'
scan "凭据字段"   '(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|passwd|password)[[:space:]]*[:=][[:space:]]*["'"'"'][^"'"'"']{6,}'

# 2) 个人路径与身份
scan "绝对家目录" '/Users/[A-Za-z0-9._-]+|/home/[A-Za-z0-9._-]+'
scan "本机用户名" 'bra'"use"
scan "个人标识"   "中国政""法|观澜""策|法""仪"

# 3) 个人数据文件（这些压根不该被打包）
BADFILES=0
for bad in '.credentials.yaml' 'workbench.db' 'settings.yaml' 'workspace.json' 'session.v4.jsonl.zstd' '.env'; do
  if find "$TARGET" -name "$bad" -not -path '*/.git/*' 2>/dev/null | grep -q .; then
    say "❌ [个人数据文件] 不该出现的文件：$bad"; BADFILES=$((BADFILES + 1))
  fi
done
if [ "$BADFILES" -eq 0 ]; then say "✅ [个人数据文件] 干净"; else HITS=$((HITS + BADFILES)); fi

# 4) --selftest：植入假密钥，检查必须变红
if [ "$WANT_SELFTEST" = "--selftest" ]; then
  say "────────────────────────────────────────"
  say "自测：往临时副本里植入假密钥，检查必须抓到"
  tmp=$(mktemp -d)
  cp -R "$TARGET/." "$tmp/" 2>/dev/null
  printf 'api_key = "sk-%s"\n' "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345" > "$tmp/__probe.txt"
  child_out=$(bash "$0" "$tmp" 2>&1)          # 先取输出再判断（见开头坑 ②）
  if printf '%s' "$child_out" | grep -q '密钥与凭据\] 命中'; then
    say "✅ 自测通过：探针被抓到（这个检查确实会红）"
  else
    say "❌ 自测失败：植入假密钥却没抓到 —— 这个检查是假的"; HITS=$((HITS + 1))
  fi
  rm -rf "$tmp"
fi

say "────────────────────────────────────────"
if [ "$HITS" -eq 0 ]; then say "结论：干净，可以分享。"; exit 0; else say "结论：有 $HITS 处命中，修完再分享。"; exit 1; fi
