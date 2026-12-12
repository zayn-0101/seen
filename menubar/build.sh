#!/bin/bash
# 编译并打包 Seen 菜单栏应用：dist/Seen.app
#
#   ./build.sh                    轻量构建（当前架构，用系统 Node，日常开发）
#   ./build.sh --bundle           分发构建（内嵌 Node 运行时，默认通用二进制）
#   ./build.sh --bundle --arch=arm64|x64|universal
#                                 指定目标架构（默认 universal）
#   ./build.sh --install          构建后安装到 ~/Applications
#
# 环境变量（自动化测试用）：
#   SEEN_BUILD_DIR  覆盖中间产物目录，默认 build
#   SEEN_DIST_DIR   覆盖构建产物目录，默认 dist
set -euo pipefail
cd "$(dirname "$0")"

REPO="$(cd .. && pwd)"
BUILD_DIR="${SEEN_BUILD_DIR:-build}"
DIST_DIR="${SEEN_DIST_DIR:-dist}"
APP="$DIST_DIR/Seen.app"
NODE_VERSION="24.15.0"
RUNTIME_CACHE="$BUILD_DIR/node-runtime/v$NODE_VERSION"
VERSION="$(cd "$REPO" && node -p "require('./package.json').version")"

BUNDLE=0
INSTALL=0
ARCH_MODE="universal"
for arg in "$@"; do
  case "$arg" in
    --bundle) BUNDLE=1 ;;
    --install) INSTALL=1 ;;
    --arch=arm64) ARCH_MODE="arm64" ;;
    --arch=x64) ARCH_MODE="x64" ;;
    --arch=universal) ARCH_MODE="universal" ;;
  esac
done

mkdir -p "$BUILD_DIR" "$DIST_DIR"

bash scripts/make-icons.sh

# 两个架构的 Node 24.15.0 都将最低系统标为 13.5。开发版保留原有目标。
MACOS_TARGET="$(plutil -extract LSMinimumSystemVersion raw Resources/Info.plist)"
if [ "$BUNDLE" = "1" ]; then MACOS_TARGET=13.5; fi

compile_arch() {
  local target_arch="$1"
  local out="$2"
  swiftc -target "${target_arch}-apple-macosx${MACOS_TARGET}" -Onone Sources/*.swift -o "$out" -framework AppKit -framework SwiftUI -framework ServiceManagement -framework UserNotifications
}

if [ "$BUNDLE" = "1" ] && [ "$ARCH_MODE" = "universal" ]; then
  echo "编译 Swift 源码（arm64 + x86_64）…"
  compile_arch arm64 "$BUILD_DIR/Seen-arm64"
  compile_arch x86_64 "$BUILD_DIR/Seen-x64"
  lipo -create "$BUILD_DIR/Seen-arm64" "$BUILD_DIR/Seen-x64" -output "$BUILD_DIR/Seen"
elif [ "$ARCH_MODE" = "x64" ]; then
  echo "编译 Swift 源码（x86_64）…"
  compile_arch x86_64 "$BUILD_DIR/Seen"
elif [ "$ARCH_MODE" = "arm64" ]; then
  echo "编译 Swift 源码（arm64）…"
  compile_arch arm64 "$BUILD_DIR/Seen"
else
  echo "编译 Swift 源码（当前架构）…"
  swiftc -Onone Sources/*.swift -o "$BUILD_DIR/Seen" -framework AppKit -framework SwiftUI -framework ServiceManagement -framework UserNotifications
fi

if [ -d "$APP" ]; then
  PREVIOUS_APP_DIR="$(mktemp -d "$BUILD_DIR/previous-app.XXXXXX")"
  mv "$APP" "$PREVIOUS_APP_DIR/Seen.app"
fi
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BUILD_DIR/Seen" "$APP/Contents/MacOS/Seen"

PLIST="$APP/Contents/Info.plist"
cp Resources/Info.plist "$PLIST"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$PLIST"
plutil -replace CFBundleVersion -string "${VERSION%%[-+]*}" "$PLIST"
if [ "$BUNDLE" = "1" ]; then
  plutil -replace LSMinimumSystemVersion -string "$MACOS_TARGET" "$PLIST"
  plutil -remove SeenRepoPath "$PLIST"
else
  plutil -replace SeenRepoPath -string "$REPO" "$PLIST"
fi

cp Resources/StatusIcon@1x.png Resources/StatusIcon@2x.png "$APP/Contents/Resources/"
cp Resources/BrandIcon.png Resources/BrandIcon@2x.png "$APP/Contents/Resources/"
if [ -f Resources/AppIcon.icns ]; then cp Resources/AppIcon.icns "$APP/Contents/Resources/"; fi

fetch_node() {
  local node_arch="$1"
  local dest="$RUNTIME_CACHE/node-$node_arch"
  if [ -x "$dest" ]; then return 0; fi
  mkdir -p "$RUNTIME_CACHE"
  local tarball="node-v${NODE_VERSION}-darwin-${node_arch}.tar.gz"
  local dirname="node-v${NODE_VERSION}-darwin-${node_arch}"
  local sums="$BUILD_DIR/SHASUMS256-${node_arch}.txt"
  echo "  下载 https://nodejs.org/dist/v${NODE_VERSION}/${tarball}"
  curl -fsSL --retry 3 --retry-all-errors --connect-timeout 10 "https://nodejs.org/dist/v${NODE_VERSION}/${tarball}" -o "$BUILD_DIR/$tarball"
  curl -fsSL --retry 3 --retry-all-errors --connect-timeout 10 "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt" -o "$sums"
  local expected
  expected="$(awk -v file="$tarball" '$2 == file { print $1 }' "$sums" | head -n 1)"
  if [ -z "$expected" ]; then
    echo "  × SHASUMS256.txt 里没有 $tarball，已中止" >&2
    rm -f "$BUILD_DIR/$tarball" "$sums"
    return 1
  fi
  echo "$expected  $tarball" | (cd "$BUILD_DIR" && shasum -a 256 -c -)
  rm -f "$sums"
  tar -xzf "$BUILD_DIR/$tarball" -C "$BUILD_DIR"
  install -m 755 "$BUILD_DIR/$dirname/bin/node" "$dest.tmp.$$"
  mv "$dest.tmp.$$" "$dest"
  rm -rf "$BUILD_DIR/$dirname" "$BUILD_DIR/$tarball"
  return 0
}

if [ "$BUNDLE" = "1" ]; then
  echo "准备 Node 运行时（v${NODE_VERSION}，${ARCH_MODE}）…"
  mkdir -p "$APP/Contents/Resources/runtime"
  case "$ARCH_MODE" in
    arm64)
      fetch_node arm64
      cp "$RUNTIME_CACHE/node-arm64" "$APP/Contents/Resources/runtime/node-arm64"
      ;;
    x64)
      fetch_node x64
      cp "$RUNTIME_CACHE/node-x64" "$APP/Contents/Resources/runtime/node-x64"
      ;;
    *)
      fetch_node arm64
      fetch_node x64
      cp "$RUNTIME_CACHE/node-arm64" "$APP/Contents/Resources/runtime/node-arm64"
      cp "$RUNTIME_CACHE/node-x64" "$APP/Contents/Resources/runtime/node-x64"
      ;;
  esac
  chmod 755 "$APP/Contents/Resources/runtime/"*

  echo "复制服务代码 …"
  APP_RES="$APP/Contents/Resources/app"
  mkdir -p "$APP_RES"
  mkdir -p "$APP_RES/core"
  cp -R "$REPO/core/lib" "$REPO/core/package.json" "$REPO/core/LICENSE" "$REPO/core/README.md" "$APP_RES/core/"
  cp -R "$REPO/server" "$REPO/web" "$APP_RES/"
  cp "$REPO/package.json" "$APP_RES/"
  echo "  运行时 + 代码：$(du -sh "$APP/Contents/Resources" | cut -f1)"
fi

SIGN_IDENTITY="${SEEN_SIGN_IDENTITY:-Seen Local Signing}"
if security find-certificate -c "$SIGN_IDENTITY" >/dev/null 2>&1; then
  if codesign --force --deep --sign "$SIGN_IDENTITY" "$APP" >/dev/null 2>&1; then
    echo "已用固定证书签名：${SIGN_IDENTITY}（重装后系统权限可保留）"
  else
    echo "警告：固定证书 ${SIGN_IDENTITY} 签名失败，回退 ad-hoc"
    codesign --force --deep --sign - "$APP"
  fi
else
  echo "未找到固定证书 ${SIGN_IDENTITY}，使用 ad-hoc 签名（每次重打包会重置系统权限）"
  codesign --force --deep --sign - "$APP"
fi
codesign --verify --deep --strict "$APP"
BUILT_ARCHS="$(lipo -archs "$APP/Contents/MacOS/Seen")"
echo "构建完成：$(cd "$DIST_DIR" && pwd)/Seen.app（版本 ${VERSION}，${BUILT_ARCHS}$([ "$BUNDLE" = "1" ] && echo "，含运行时" || echo "，不含运行时")）"

if [ "$INSTALL" = "1" ]; then
  bash install-app.sh "$APP" "$HOME/Applications/Seen.app"
fi
