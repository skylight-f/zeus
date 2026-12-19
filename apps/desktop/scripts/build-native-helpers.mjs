#!/usr/bin/env node
/* global process */
import { chmod, copyFile, cp, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { prepareComputerNativeArtifacts, resolveComputerNativeBuildInputs } from './build-computer-native.mjs';

/** 桌面应用构建根目录。 */
const desktopRoot = resolve(import.meta.dirname, '..');
/** 原生辅助程序统一随当前构建输出。 */
const outputDirectory = resolve(desktopRoot, 'dist/native');
/** Swift 编译目标与当前 Node 架构保持一致。 */
const architecture = process.arch === 'x64' ? 'x86_64' : 'arm64';
/** 跨平台小助手共用一份 Rust 源码，按当前平台与架构独立构建。 */
const helpersManifest = resolve(desktopRoot, 'native/helpers/Cargo.toml');
/** 小助手目标文件只写入工作树缓存，不污染 crate 目录或产物目录。 */
const helpersTargetDirectory = resolve(desktopRoot, '../../.tmp/native-helpers-target', process.platform, process.arch);

if (!['darwin', 'win32'].includes(process.platform)) throw new Error('Astra 原生辅助程序仅支持 macOS 和 Windows。');

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });

if (process.platform === 'darwin') {
  await buildMacHelpers();
  /** 原生更新窗口与助手一起打包当前发行图标，避免读取 ASAR 内资源。 */
  await copyFile(resolve(desktopRoot, 'assets/icon.png'), resolve(outputDirectory, 'AstraUpdateIcon.png'));
} else {
  await buildWindowsHelpers();
}

/** CUA 私有 worker 提供原生光标浮层；同进程 TypeScript SDK 不具备此能力。 */
await prepareComputerWorker();

/** SDK 与 worker 使用同一份受控源码，保持官方 ABI 与私有认证配置一致。 */
async function prepareComputerWorker() {
  /** 专属模块负责来源、编译和两层缓存；本脚本只组装桌面产物。 */
  const native = await prepareComputerNativeArtifacts(await resolveComputerNativeBuildInputs(desktopRoot));
  await copyFile(native.workerPath, resolve(outputDirectory, process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'));
  if (process.platform === 'darwin') await chmod(resolve(outputDirectory, 'cua-driver'), 0o755);
  /** 绑定代码沿用固定官方 SDK；私有组件组装到应用产物，不改共享 node_modules。 */
  const sdkRoot = resolve(dirname(await realpath(fileURLToPath(import.meta.resolve('@trycua/cua-driver')))), '..');
  /** 从实际 SDK 包解析绑定依赖，开发运行不依赖 pnpm 的间接依赖提升。 */
  const sdkRequire = createRequire(resolve(sdkRoot, 'package.json'));
  /** 官方核心绑定的 CommonJS 入口位于包内 dist/cjs。 */
  const coreRoot = resolve(dirname(sdkRequire.resolve('@ubjs/core')), '../..');
  /** 官方库定位器只读解析文件，保留对应 Node 运行包。 */
  const nodeRoot = dirname(sdkRequire.resolve('@ubjs/node/package.json'));
  await cp(coreRoot, resolve(outputDirectory, 'node_modules/@ubjs/core'), { recursive: true });
  await cp(nodeRoot, resolve(outputDirectory, 'node_modules/@ubjs/node'), { recursive: true });
  /** 官方绑定与 Electron 权限适配层共用本应用 SDK。 */
  const sdkOutput = resolve(outputDirectory, 'cua-sdk');
  await mkdir(sdkOutput, { recursive: true });
  await copyFile(resolve(sdkRoot, 'package.json'), resolve(sdkOutput, 'package.json'));
  await cp(resolve(sdkRoot, 'dist'), resolve(sdkOutput, 'dist'), { recursive: true });
  /** 官方 Node FFI 与绑定保持不变，宿主原生库按相同 ABI 构建。 */
  const platformPackage = `@trycua/cua-driver-${process.platform}-${process.arch}${process.platform === 'win32' ? '-msvc' : ''}`;
  /** 原生平台包从 SDK 的真实依赖解析，不使用全局安装。 */
  const platformRoot = dirname(sdkRequire.resolve(`${platformPackage}/package.json`));
  /** 让官方 resolveLibPath 在绑定代码的上级目录找到本应用私有平台包。 */
  const platformOutput = resolve(outputDirectory, 'node_modules', platformPackage);
  await cp(platformRoot, platformOutput, { recursive: true });
  await copyFile(native.sdkPath, resolve(platformOutput, process.platform === 'win32' ? 'cua_driver_sdk.dll' : 'libcua_driver_sdk.dylib'));
  if (process.platform === 'win32') return;
  // 官方 worker 的环境白名单不含主题目录；固定启动器仅补入本应用只读资源路径。
  await writeFile(
    resolve(outputDirectory, 'AstraComputerWorker'),
    '#!/bin/sh\n# Astra 私有 CUA worker：继承宿主身份，不创建可重连的外部服务。\nworker_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)" || exit 1\nexport CUA_DRIVER_CURSOR_THEME_DIR="$worker_dir/../../assets/computer-cursor"\nexec "$worker_dir/cua-driver" "$@"\n',
  );
  await chmod(resolve(outputDirectory, 'AstraComputerWorker'), 0o755);
}

/** 工作树内的原生缓存按工具链和每个助手的编译输入分别失效。 */
async function buildMacHelpers() {
  const cacheRoot = resolve(desktopRoot, '../../.tmp/macos-native-helpers');
  const nodeHeaders = resolve(dirname(process.execPath), '../include/node');
  const xcrun = '/usr/bin/xcrun';
  const execute = promisify(execFile);
  const toolchain = await Promise.all([['--show-sdk-path'], ['--show-sdk-build-version'], ['clang++', '--version'], ['swiftc', '--version']].map(async (args) => (await execute(xcrun, ['--sdk', 'macosx', ...args])).stdout.trim()));
  const compilerEnvironment = Object.fromEntries(
    ['DEVELOPER_DIR', 'SDKROOT', 'TOOLCHAINS', 'CPATH', 'CPLUS_INCLUDE_PATH', 'C_INCLUDE_PATH', 'OBJC_INCLUDE_PATH', 'LIBRARY_PATH', 'MACOSX_DEPLOYMENT_TARGET'].map((name) => [name, process.env[name] ?? '']),
  );
  // 外部头文件和库可在路径不变时更新，使用这些覆盖项的构建直接编译。
  const cacheEnabled = !['CPATH', 'CPLUS_INCLUDE_PATH', 'C_INCLUDE_PATH', 'OBJC_INCLUDE_PATH', 'LIBRARY_PATH'].some((name) => compilerEnvironment[name]);
  const buildIdentity = [architecture, toolchain, compilerEnvironment, sha256(await readFile(fileURLToPath(import.meta.url)))];
  const swiftHelpers = [
    ['UpdateProgressPanel.swift', 'AstraUpdateProgress', ['AppKit']],
    ['KnowledgeOCR.swift', 'AstraKnowledgeOCR', ['AppKit', 'ImageIO', 'PDFKit', 'Vision']],
  ];
  await mkdir(cacheRoot, { recursive: true });
  await buildMacHelper(
    'MenuBarAppearance.mm',
    'AstraMenuBarAppearance.node',
    ['clang++', '-std=c++17', '-fobjc-arc', '-shared', '-undefined', 'dynamic_lookup', '-arch', architecture, '-mmacosx-version-min=13.0', '-I', nodeHeaders, '-framework', 'Cocoa', '-framework', 'QuartzCore'],
    await hashNodeHeaders(nodeHeaders),
  );
  for (const [source, name, frameworks] of swiftHelpers) {
    await buildMacHelper(source, name, ['swiftc', '-parse-as-library', '-O', ...frameworks.flatMap((framework) => ['-framework', framework]), '-target', `${architecture}-apple-macos13.0`]);
  }
  await buildRustHelpers();

  async function buildMacHelper(sourceName, name, args, headerHash) {
    const source = resolve(desktopRoot, 'native', sourceName);
    const output = resolve(outputDirectory, name);
    const compile = () => executeNativeBuild(xcrun, ['--sdk', 'macosx', ...args, source, '-o', output]);
    if (!cacheEnabled) {
      await compile();
      return;
    }
    const sourceHash = sha256(await readFile(source));
    const key = sha256(JSON.stringify([buildIdentity, sourceName, name, args, sourceHash, headerHash]));
    const cachePath = resolve(cacheRoot, `${name}-${key}`);
    const cached = await readFile(cachePath).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (cached && cached.length > 32 && cached.subarray(0, 32).toString('hex') === sha256(cached.subarray(32))) {
      await writeFile(output, cached.subarray(32), { mode: 0o755 });
      console.log(`macOS 原生助手缓存命中：${name}`);
      return;
    }

    await compile();
    if (sha256(await readFile(source)) !== sourceHash) throw new Error(`原生助手源码在编译期间变更：${sourceName}`);
    const binary = await readFile(output);
    const staged = `${cachePath}.${randomUUID()}`;
    try {
      // 摘要与二进制在同一个文件中原子发布，失败或并发构建不会留下半份缓存。
      await writeFile(staged, Buffer.concat([Buffer.from(sha256(binary), 'hex'), binary]), { flag: 'wx' });
      await rename(staged, cachePath);
    } finally {
      await rm(staged, { force: true });
    }
  }
}

async function hashNodeHeaders(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => resolve(entry.parentPath, entry.name))
    .sort();
  const hash = createHash('sha256');
  for (const file of files) hash.update(JSON.stringify([file, sha256(await readFile(file))]));
  return hash.digest('hex');
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** Git askpass 与浏览器原生桥共用同一 crate；输出按平台重命名为现有调用名称。 */
async function buildRustHelpers() {
  const rustTarget = process.platform === 'win32' ? (process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc') : null;
  const args = ['build', '--release', '--locked', '--manifest-path', helpersManifest, '--target-dir', helpersTargetDirectory];
  if (rustTarget) args.push('--target', rustTarget);
  await executeNativeBuild('cargo', args);
  const releaseDirectory = resolve(helpersTargetDirectory, ...(rustTarget ? [rustTarget] : []), 'release');
  const extension = process.platform === 'win32' ? '.exe' : '';
  for (const [binaryName, outputName] of [
    ['astra-git-askpass', 'AstraGitAskpass'],
    ['astra-browser-native-host', 'AstraBrowserNativeHost'],
  ]) {
    const outputPath = resolve(outputDirectory, `${outputName}${extension}`);
    await copyFile(resolve(releaseDirectory, `${binaryName}${extension}`), outputPath);
    if (process.platform !== 'win32') await chmod(outputPath, 0o755);
  }
}

/** Windows 安全与运行时助手均按当前目标架构编译，不复用其他平台二进制。 */
async function buildWindowsHelpers() {
  /** 三个原生助手使用独立目录并行编译；全部退出后再组装，任一失败都阻止打包。 */
  const results = await Promise.allSettled([buildWindowsSecurityHelper(), buildWindowsRuntime(), buildRustHelpers()]);
  /** 保留全部编译错误，不因首个失败留下仍在后台写文件的构建。 */
  const failures = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
  if (failures.length) throw new AggregateError(failures, 'Windows 原生辅助程序构建失败。');
}

/** .NET 安全助手按架构发布，原生桥与 Git askpass 已迁到独立 Rust 助手。 */
async function buildWindowsSecurityHelper() {
  /** 独立发布目录防止 .NET 中间文件进入最终安装器。 */
  const publishDirectory = resolve(desktopRoot, '../../.tmp/windows-security-publish', process.arch);
  await executeNativeBuild('dotnet', [
    'publish',
    resolve(desktopRoot, 'native/WindowsSecurityHelper.csproj'),
    '-c',
    'Release',
    '-r',
    `win-${process.arch}`,
    '--self-contained',
    'true',
    '-p:PublishSingleFile=true',
    '-p:IncludeNativeLibrariesForSelfExtract=true',
    '-o',
    publishDirectory,
  ]);
  await copyFile(resolve(publishDirectory, 'astra-windows-security.exe'), resolve(outputDirectory, 'astra-windows-security.exe'));
}

/** Rust 运行时单独编译，输出目录不与 .NET 或 CUA 构建共享。 */
async function buildWindowsRuntime() {
  /** Rust 产物固定在当前工作树，不污染共享源码或其他架构。 */
  const targetDirectory = resolve(desktopRoot, '../../.tmp/windows-runtime-target', process.arch);
  /** 显式目标防止 ARM Windows 上的 x64 编译器静默生成错误架构。 */
  const rustTarget = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  await executeNativeBuild('cargo', ['build', '--release', '--locked', '--target', rustTarget, '--manifest-path', resolve(desktopRoot, 'native/windows-runtime/Cargo.toml'), '--target-dir', targetDirectory]);
  await copyFile(resolve(targetDirectory, rustTarget, 'release/astra-windows-runtime.exe'), resolve(outputDirectory, 'AstraWindowsRuntime.exe'));
}

/** 所有原生编译直接传递参数，Windows 路径中的空格不会改变命令边界。 */
async function executeNativeBuild(command, args) {
  await new Promise((resolveBuild, rejectBuild) => {
    /** 当前构建拥有的编译进程，日志由外层统一保存。 */
    const child = spawn(command, args, { stdio: 'inherit' });
    child.once('error', rejectBuild);
    child.once('exit', (code) => (code === 0 ? resolveBuild() : rejectBuild(new Error(`${command} 原生构建失败：${code}`))));
  });
}
