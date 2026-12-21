#!/bin/bash
# 推送到 GitHub（v2：不需要打开 github.com 网页）
#
# 为什么是 v2：github.com 的**网页**被墙（TCP 443 超时），但
#   - api.github.com 通（实测 0.37s）
#   - ssh.github.com:443 通（实测 Permission denied = 连上了）
# 所以用「API 建仓 + API 装公钥 + SSH 推代码」三招绕开网页。
#
# 你需要准备：一个 **classic** token，勾两个 scope：
#   ☑ repo              （建仓、推代码）
#   ☑ admin:public_key  （把本机公钥装到你的账号上，这样才走得了 SSH）
# 生成地址（在**手机**或任何能打开 github.com 的设备上做，1 分钟）：
#   https://github.com/settings/tokens/new?scopes=repo,admin:public_key&description=dsh-learning-pack
#
# 用法： bash 推送到GitHub.sh
# 安全： token 只在本终端输入（不回显），只用于 curl 请求头，**不写进任何文件**。

set -uo pipefail
say() { printf '%s\n' "$*"; }
PUBKEY_FILE="${HOME}/.ssh/id_ed25519.pub"
REPO_NAME="dsh-learning-pack"

say "── DSH 学习包 → GitHub（API + SSH，不用开网页）──────────"
say "需要 classic token，scope 勾 repo + admin:public_key。token 输入时不显示。"
read -rsp "GitHub token: " GH_TOKEN; echo
if [ -z "${GH_TOKEN}" ]; then say "❌ 没有输入 token，退出。"; exit 1; fi

API="https://api.github.com"
AUTH=(-H "Authorization: Bearer ${GH_TOKEN}" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")

say "① 认账号（GET /user）…"
ME_JSON=$(curl -s --max-time 20 "${AUTH[@]}" "${API}/user")
GH_USER=$(printf '%s' "${ME_JSON}" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("login",""))' 2>/dev/null)
if [ -z "${GH_USER}" ]; then
  say "❌ 认不出账号，token 可能无效："; printf '%s\n' "${ME_JSON}" | head -c 300; echo; exit 1
fi
say "   ✅ ${GH_USER}"

say "② 建仓库 ${GH_USER}/${REPO_NAME}（已存在则跳过）…"
CREATE_CODE=$(curl -s -o /tmp/gh-create.json -w '%{http_code}' --max-time 25 -X POST "${AUTH[@]}" \
  "${API}/user/repos" \
  -d "{\"name\":\"${REPO_NAME}\",\"private\":false,\"description\":\"DSH 学习包：配置 / 插件 / 技能 / 踩坑笔记（学习用，已脱敏）\",\"auto_init\":false}")
case "${CREATE_CODE}" in
  201) say "   ✅ 已创建（public）" ;;
  422) say "   ℹ️ 仓库已存在，继续" ;;
  403) say "   ❌ 403：token 少了 repo scope"; head -c 200 /tmp/gh-create.json; echo; exit 1 ;;
  *)   say "   ❌ 创建失败 HTTP ${CREATE_CODE}"; head -c 300 /tmp/gh-create.json; echo; exit 1 ;;
esac

say "③ 装公钥（POST /user/keys，让 SSH 能推）…"
if [ ! -f "${PUBKEY_FILE}" ]; then say "   ❌ 找不到 ${PUBKEY_FILE}，先跑一次 ssh-keygen"; exit 1; fi
KEY_BODY=$(cat "${PUBKEY_FILE}")
KEY_TITLE="${REPO_NAME}-$(hostname -s)"
KEY_PAYLOAD=$(python3 -c 'import json,sys; print(json.dumps({"title":sys.argv[1],"key":sys.argv[2]}))' "${KEY_TITLE}" "${KEY_BODY}")
KEY_CODE=$(curl -s -o /tmp/gh-key.json -w '%{http_code}' --max-time 25 -X POST "${AUTH[@]}" \
  "${API}/user/keys" -d "${KEY_PAYLOAD}")
case "${KEY_CODE}" in
  201) say "   ✅ 公钥已装到 ${GH_USER}" ;;
  422) say "   ℹ️ 这把公钥已经装过，跳过" ;;
  403|404) say "   ❌ HTTP ${KEY_CODE}：token 少了 admin:public_key scope"; head -c 200 /tmp/gh-key.json; echo; exit 1 ;;
  *)   say "   ❌ 装公钥失败 HTTP ${KEY_CODE}"; head -c 300 /tmp/gh-key.json; echo; exit 1 ;;
esac

say "④ 配 SSH（github.com:22 有时被挡，统一走 ssh.github.com:443）…"
mkdir -p "${HOME}/.ssh" && chmod 700 "${HOME}/.ssh"
touch "${HOME}/.ssh/config" && chmod 600 "${HOME}/.ssh/config"
if ! grep -qE "^Host github\.com$" "${HOME}/.ssh/config"; then
  printf '\nHost github.com\n  HostName ssh.github.com\n  Port 443\n  User git\n  IdentityFile ~/.ssh/id_ed25519\n' >> "${HOME}/.ssh/config"
  say "   ✅ 已写入 ~/.ssh/config"
else
  say "   ℹ️ ~/.ssh/config 里已有 github.com 配置，跳过"
fi

say "⑤ 推代码…"
git remote remove origin 2>/dev/null
git remote add origin "git@github.com:${GH_USER}/${REPO_NAME}.git"
git add -A
if ! git diff --cached --quiet; then
  git -c user.name="${GIT_AUTHOR_NAME:-DSH 学习包}" -c user.email="${GIT_AUTHOR_EMAIL:-noreply@example.com}" \
    commit -q -m "更新：DSH 学习包" && say "   ✅ 已补一个提交"
fi
if git push -u origin main 2>&1 | tail -4; then
  say ""
  say "✅ 完成：https://github.com/${GH_USER}/${REPO_NAME}"
  say "   （token 没有被写进任何文件；remote 走 SSH，以后推送不用再输 token）"
else
  say "❌ 推送失败：多半是公钥刚上传还没生效，等 10 秒后直接重跑  git push -u origin main"
  exit 1
fi
rm -f /tmp/gh-create.json /tmp/gh-key.json
