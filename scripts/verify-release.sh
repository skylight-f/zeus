#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "${ASTRA_FAST_RELEASE:-0}" = "1" ]; then
  echo 'Astra verify-release: 快速发布模式由独立作业执行 verify:publish，本作业只负责正式打包和致命产物校验。'
else
  pnpm verify:publish
fi
release_output_dir="${ASTRA_RELEASE_OUTPUT_DIR:-.tmp/astra-release/verify}"
ASTRA_PACKAGE_OUTPUT_DIR="$release_output_dir" pnpm package:mac:release

version="$(node --input-type=module -e "import { assertDistributionVersions } from './scripts/desktop-distribution.mjs'; process.stdout.write(assertDistributionVersions())")"
app_name="$(node --input-type=module -e "import { distributionAppName } from './scripts/desktop-distribution.mjs'; process.stdout.write(distributionAppName)")"
artifact_prefix="$(node --input-type=module -e "import { distributionArtifactPrefix } from './scripts/desktop-distribution.mjs'; process.stdout.write(distributionArtifactPrefix)")"
arch="$(uname -m)"
case "$arch" in
  arm64)
    package_arch="arm64"
    app="$release_output_dir/mac-arm64/$app_name.app"
    ;;
  x86_64)
    package_arch="x64"
    app="$release_output_dir/mac/$app_name.app"
    ;;
  *) echo "Astra verify-release: unsupported macOS arch $arch" >&2; exit 1 ;;
esac

dmg="$release_output_dir/${artifact_prefix}-${version}-${package_arch}.dmg"
homebrew_cask="$(node --input-type=module -e "import { astraDistribution as d } from './scripts/desktop-distribution.mjs'; process.stdout.write(d.cask)")"
generated_cask="$release_output_dir/homebrew/$homebrew_cask.rb"
release_manifest="$release_output_dir/astra-release-manifest.json"
source_repository="$(node --input-type=module -e "import { astraDistribution as d } from './scripts/desktop-distribution.mjs'; process.stdout.write(d.repository)")"
homebrew_tap="$(node --input-type=module -e "import { astraDistribution as d } from './scripts/desktop-distribution.mjs'; process.stdout.write(d.homebrewTap)")"
node scripts/generate-homebrew-cask.mjs "$version" "$package_arch" "$dmg" "$generated_cask"

for required in "$dmg" "$app" "$generated_cask"; do
  if [ ! -e "$required" ]; then
    echo "Astra verify-release: missing required release artifact $required" >&2
    exit 1
  fi
done

app_executable="$app/Contents/MacOS/$app_name"
if [ ! -x "$app_executable" ]; then
  echo "Astra verify-release: packaged app executable is missing or not executable: $app_executable" >&2
  exit 1
fi

signed="false"
notarized="false"
signature_details="$(/usr/bin/codesign -dv --verbose=4 "$app" 2>&1 || true)"
if printf '%s\n' "$signature_details" | grep -q 'Authority=Developer ID Application:'; then
  signed="true"
fi
if [ "$signed" = "true" ] && /usr/bin/xcrun stapler validate "$app" >/dev/null 2>&1; then
  notarized="true"
fi

if [ "${ASTRA_REQUIRE_DISTRIBUTABLE_RELEASE:-0}" = "1" ] && { [ "$signed" != "true" ] || [ "$notarized" != "true" ]; }; then
  echo 'Astra verify-release: public Homebrew release requires a Developer ID signature and Apple notarization.' >&2
  exit 1
fi

ASTRA_RELEASE_OUTPUT_DIR="$release_output_dir" node scripts/generate-release-manifest.mjs "$version" "stable" "$source_repository" "$release_manifest" "$homebrew_tap" "$signed" "$notarized"
for required in "$release_manifest"; do
  if [ ! -e "$required" ]; then
    echo "Astra verify-release: missing required release artifact $required" >&2
    exit 1
  fi
done

# 使用 Electron 的 Node 模式加载包内可执行文件，验证 macOS .app 物理产物不是空壳。
if ! ELECTRON_RUN_AS_NODE=1 "$app_executable" -e 'if (!process.versions.electron) process.exit(1); console.log(`electron=${process.versions.electron};node=${process.versions.node};arch=${process.arch}`);'; then
  echo 'Astra verify-release: packaged app executable failed to load' >&2
  exit 1
fi

# 非 GUI 模式验证包内 Renderer、Main、Preload 结构，并确认没有夹带 Codex CLI。
# 真实本地服务启动、127.0.0.1 绑定和 /health 响应必须由开发或安装包的真实运行验收单独证明。
if ! ELECTRON_RUN_AS_NODE=1 "$app_executable" scripts/verify-packaged-app-health.mjs "$app"; then
  echo 'Astra verify-release: packaged app content integrity check failed' >&2
  exit 1
fi

if ! grep -Fq "app \"$app_name.app\"" "$generated_cask"; then
  echo "发行校验：Homebrew cask 必须安装 $app_name.app" >&2
  exit 1
fi

if ! grep -q 'uninstall quit: "dev.hypha.astra"' "$generated_cask"; then
  echo 'Astra verify-release: Homebrew cask must quit the Astra bundle during uninstall' >&2
  exit 1
fi

if ! grep -q "depends_on arch: :${package_arch/x64/x86_64}" "$generated_cask"; then
  echo "Astra verify-release: Homebrew cask must declare the packaged architecture $package_arch" >&2
  exit 1
fi

if ! grep -q 'Application Support/Astra' "$generated_cask"; then
  echo 'Astra verify-release: Homebrew cask must zap Astra user data path' >&2
  exit 1
fi

node -e '
  const fs = require("fs");
  const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (manifest.homebrew?.tap !== process.argv[2]) process.exit(1);
  if (manifest.homebrew?.cask !== process.argv[5]) process.exit(1);
  if (manifest.homebrew?.installCommand !== `brew install --cask ${process.argv[2]}/${process.argv[5]}`) process.exit(1);
  if (manifest.signed !== (process.argv[3] === "true")) process.exit(1);
  if (manifest.notarized !== (process.argv[4] === "true")) process.exit(1);
' "$release_manifest" "$homebrew_tap" "$signed" "$notarized" "$homebrew_cask"

if [ "$signed" != "true" ]; then
  echo 'Astra verify-release: Developer ID signing is not configured; local ad-hoc DMG verified only, without Apple notarization.' >&2
fi
