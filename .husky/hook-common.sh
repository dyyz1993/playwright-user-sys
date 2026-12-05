# pre-commit / pre-push 共用的函数。
# husky 只执行 .husky/ 下与 git 钩子同名的文件，这个文件由钩子自己 source（依赖钩子先定义 REPO_ROOT）。
#
# ⚠️ 这里的函数必须在 `sh -e` 下安全：husky 就是这样执行钩子的（.husky/_/h 里的 `sh -e "$s"`）。
# 任何一行意外返回非 0 都会让钩子当场退出，所以本文件里的函数一律显式 return 0，不依赖"上一条命令的状态"。

# node 由 nvm 管理时，git 从 IDE / 图形界面被调用会拿不到交互 shell 的 PATH。
# 这里只做一次保守的 PATH 补充：优先 .nvmrc 指定的版本，否则取最高的、同时带 node 和 pnpm 的版本；
# 找不到就保持原样，走 hook_check_deps 的跳过提示。不去 source nvm.sh（慢，且会改动当前 shell 环境）。
hook_ensure_node_path() {
  if command -v node >/dev/null 2>&1 && command -v pnpm >/dev/null 2>&1; then
    return 0
  fi
  nvm_dir="${NVM_DIR:-$HOME/.nvm}"
  if [ ! -d "$nvm_dir/versions/node" ]; then
    return 0
  fi
  candidate=""
  if [ -f "$REPO_ROOT/.nvmrc" ]; then
    requested=$(tr -d 'v \t\r\n' < "$REPO_ROOT/.nvmrc" 2>/dev/null) || true
    candidate=$(ls -d "$nvm_dir/versions/node/v$requested" "$nvm_dir/versions/node/v$requested."* 2>/dev/null | tail -1 || true)
  fi
  if [ -z "$candidate" ] || [ ! -x "$candidate/bin/pnpm" ]; then
    candidate=$(for dir in "$nvm_dir"/versions/node/*; do
      if [ -x "$dir/bin/node" ] && [ -x "$dir/bin/pnpm" ]; then
        echo "$dir"
      fi
    done | tail -1)
  fi
  if [ -n "$candidate" ]; then
    PATH="$candidate/bin:$PATH"
    export PATH
  fi
  return 0
}

# 用法：hook_check_deps "<步骤名>" "<重新执行的动作>"，如 hook_check_deps "lint" "推送"
# 可执行返回 0，需跳过返回 1（已打印原因）
hook_check_deps() {
  if ! command -v node >/dev/null 2>&1 || ! command -v pnpm >/dev/null 2>&1; then
    echo "⚠️  未找到 pnpm / node，已跳过 $1。"
    echo "   node 由 nvm 管理时，钩子可能拿不到交互 shell 的 PATH：请在项目目录的终端里重新$2；CI 仍会检查"
    return 1
  fi
  if [ ! -d "$REPO_ROOT/node_modules" ]; then
    echo "⚠️  依赖未安装（node_modules 不存在），已跳过 $1，请先 pnpm install；CI 仍会检查"
    return 1
  fi
  # 只有上面两种显式 return 1 的情况才跳过；其余一律可执行
  return 0
}
