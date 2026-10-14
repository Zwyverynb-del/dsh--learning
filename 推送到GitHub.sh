#!/bin/bash
# 一键把这个学习包推到你的 GitHub（本脚本不保存任何凭据）
#
# 用法：  bash 推送到GitHub.sh
# 需要：  一个 GitHub Personal Access Token（只需 repo 权限）
#         创建地址：https://github.com/settings/tokens/new?scopes=repo&description=dsh-learning-pack
# 说明：  token 只在本终端里输入（不回显），用完即被本脚本从 git 配置里清掉。
set -uo pipefail
cd "$(dirname "$0")"

echo "── DSH 学习包 → GitHub ──────────────────────────────"
read -rp "GitHub 用户名: " GH_USER
read -rp "仓库名 [dsh-learning-pack]: " REPO; REPO=${REPO:-dsh-learning-pack}
read -rp "可见性 public/private [public]: " VIS; VIS=${VIS:-public}
echo "提示：token 输入时不显示。创建地址见本脚本开头注释。"
read -rsp "GitHub Token（repo 权限）: " GH_TOKEN; echo

if [ -z "$GH_USER" ] || [ -z "$GH_TOKEN" ]; then echo "❌ 用户名或 token 为空，退出。"; exit 1; fi
PRIVATE=false; [ "$VIS" = "private" ] && PRIVATE=true

echo "① 创建仓库 $GH_USER/$REPO（已存在则跳过）…"
code=$(curl -s -o /tmp/gh-create-$$.json -w '%{http_code}' \
  -X POST https://api.github.com/user/repos \
  -H "Authorization: Bearer $GH_TOKEN" \
  -H "Accept: application/vnd.github+json" \
  -d "{\"name\":\"$REPO\",\"private\":$PRIVATE,\"description\":\"DSH 学习包：配置 / 插件 / 技能 / 踩坑笔记（学习用，已脱敏）\"}")
case "$code" in
  201) echo "   ✅ 已创建（$VIS）" ;;
  422) echo "   ℹ️ 仓库已存在，继续推送" ;;
  401) echo "   ❌ token 无效或权限不足"; exit 1 ;;
  *)   echo "   ❌ 创建失败 HTTP $code："; head -c 300 /tmp/gh-create-$$.json; echo; exit 1 ;;
esac

echo "② 本地提交检查…"
git add -A
if ! git diff --cached --quiet; then
  git -c user.name="${GIT_AUTHOR_NAME:-DSH 学习包}" -c user.email="${GIT_AUTHOR_EMAIL:-noreply@example.com}" \
    commit -q -m "更新：DSH 学习包" && echo "   ✅ 已补一个提交"
else
  echo "   ✅ 工作区干净，无需新提交"
fi

echo "③ 推送（token 只在本次命令里用，随后从 remote 抹掉）…"
git remote remove origin 2>/dev/null || true
git remote add origin "https://$GH_USER:$GH_TOKEN@github.com/$GH_USER/$REPO.git"
if git push -u origin main 2>&1 | tail -3; then
  git remote set-url origin "https://github.com/$GH_USER/$REPO.git"
  git config credential.helper osxkeychain   # 以后你自己推就不用再输 token
  echo
  echo "✅ 完成：https://github.com/$GH_USER/$REPO"
  echo "   （remote 已改回不含 token 的地址：$(git remote get-url origin)）"
else
  git remote set-url origin "https://github.com/$GH_USER/$REPO.git"
  echo "❌ 推送失败：请检查仓库名/权限/网络后重跑本脚本。"
  exit 1
fi
rm -f /tmp/gh-create-$$.json
