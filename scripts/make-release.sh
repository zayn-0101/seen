#!/bin/bash
# 生成可分发的安装镜像：dist/Seen-v<version>.dmg
#
# 内含已打包的 Seen.app（内嵌 Node 运行时与服务代码）+ Applications 软链，
# 用户打开 dmg 把 app 拖进「应用程序」即可。
#
#   ./scripts/make-release.sh                 默认通用二进制（arm64 + x64）
#   ./scripts/make-release.sh --arch=arm64    只出 Apple Silicon 版
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="$(node -p "require('./package.json').version")"
APP="menubar/dist/Seen.app"
ARCH_MODE="universal"
for arg in "$@"; do
  case "$arg" in
    --arch=arm64) ARCH_MODE="arm64" ;;
    --arch=x64) ARCH_MODE="x64" ;;
    --arch=universal) ARCH_MODE="universal" ;;
    *) echo "不支持的参数：$arg" >&2; exit 2 ;;
  esac
done
if [ "$ARCH_MODE" = "universal" ]; then
  DMG="dist/Seen-v$VERSION.dmg"
else
  DMG="dist/Seen-v$VERSION-$ARCH_MODE.dmg"
fi

if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?(\+[A-Za-z0-9.-]+)?$ ]]; then
  echo "根目录 package.json 的版本号无效" >&2
  exit 1
fi
if [ -L "$DMG" ] || { [ -e "$DMG" ] && [ ! -f "$DMG" ]; }; then
  echo "目标不是普通文件，已停止：$DMG" >&2
  exit 1
fi

# build.sh 递归复制这三个目录，避免把日志、环境配置等本机文件放进公开包。
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  EXTRA="$(git ls-files --others -- core/lib server web)"
  if [ -n "$EXTRA" ]; then
    echo "服务目录含未跟踪文件，已停止打包。请核对 git ls-files --others -- core/lib server web" >&2
    exit 1
  fi
fi

echo "== 构建打包版（${ARCH_MODE}）=="
(cd menubar && SEEN_BUILD_DIR=build SEEN_DIST_DIR=dist ./build.sh --bundle --arch="$ARCH_MODE")

echo "== 准备镜像内容 =="
mkdir -p menubar/build dist
WORK="$(mktemp -d "$PWD/menubar/build/release-$VERSION.XXXXXX")"
STAGE="$WORK/image"
CANDIDATE="$WORK/${DMG##*/}"
mkdir "$STAGE"
ditto --noextattr --noacl "$APP" "$STAGE/Seen.app"
ln -s /Applications "$STAGE/Applications"
codesign --verify --deep --strict "$STAGE/Seen.app"
PLIST="$STAGE/Seen.app/Contents/Info.plist"
for key in CFBundleShortVersionString CFBundleVersion; do
  expected="$VERSION"
  if [ "$key" = CFBundleVersion ]; then expected="${VERSION%%[-+]*}"; fi
  if [ "$(plutil -extract "$key" raw "$PLIST")" != "$expected" ]; then
    echo "应用版本不匹配：$key" >&2
    exit 1
  fi
done

# 分别读每个二进制的最低系统要求，通用主程序要同时检查两份切片。
MIN_MACOS="$(plutil -extract LSMinimumSystemVersion raw "$PLIST")"
CONTENTS="$STAGE/Seen.app/Contents"
RUNTIMES=(Resources/runtime/node-arm64 Resources/runtime/node-x64)
if [ "$ARCH_MODE" != universal ]; then RUNTIMES=("Resources/runtime/node-$ARCH_MODE"); fi
for executable in MacOS/Seen "${RUNTIMES[@]}"; do
  required="$(otool -arch all -l "$CONTENTS/$executable" | awk '$1 == "minos" {print $2}' | sort -V | tail -n 1)"
  if [ -z "$required" ] || [ "$(printf '%s\n' "$required" "$MIN_MACOS" | sort -V | tail -n 1)" != "$MIN_MACOS" ]; then
    echo "最低系统校验失败：$executable 要求 ${required:-未知}，应用声明 $MIN_MACOS" >&2
    exit 1
  fi
done

echo "== 生成 dmg =="
hdiutil create -volname "Seen $VERSION" -srcfolder "$STAGE" -format UDZO "$CANDIDATE" >/dev/null
hdiutil verify "$CANDIDATE" >/dev/null

# 先保留旧文件的另一个硬链接，再在同一卷内原子替换。任何一步失败仍能取回旧包。
if [ -f "$DMG" ]; then
  BACKUP="$WORK/previous-${DMG##*/}"
  ln "$DMG" "$BACKUP"
  echo "已保留上一份安装包：$BACKUP"
fi
mv "$CANDIDATE" "$DMG"

echo
printf '完成：%s/%s（%s）\n' "$PWD" "$DMG" "$(du -h "$DMG" | cut -f1)"
shasum -a 256 "$DMG"
