#!/usr/bin/env node
import { distributionAppName, distributionArtifactPrefix, readDistributionVersion } from './desktop-distribution.mjs';
/* global console, process */
import { astraDistribution } from './desktop-distribution.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sha256File } from './release-script-utils.mjs';

export { sha256File } from './release-script-utils.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, '..');

function normalizeCaskArchitecture(arch) {
  if (arch === 'arm64') {
    return { artifact: 'arm64', homebrew: ':arm64' };
  }
  if (arch === 'x64') {
    return { artifact: 'x64', homebrew: ':x86_64' };
  }
  throw new Error(`Astra Homebrew cask 不支持架构：${arch}`);
}

export function renderHomebrewCask({ version, arch, sha256 }) {
  const normalizedArch = normalizeCaskArchitecture(arch);
  return `cask "${astraDistribution.cask}" do
  version "${version}"
  sha256 "${sha256}"

  url "https://github.com/${astraDistribution.repository}/releases/download/${astraDistribution.releaseTagPrefix}#{version}/${distributionArtifactPrefix}-#{version}-${normalizedArch.artifact}.dmg"
  name "${distributionAppName}"
  desc "Local-first AI development workbench"
  homepage "https://github.com/${astraDistribution.repository}"

  depends_on macos: :ventura
  depends_on arch: ${normalizedArch.homebrew}

  app "${distributionAppName}.app"

  uninstall quit: "dev.hypha.astra"

  zap trash: [
    "~/Library/Application Support/Astra",
    "~/Library/Caches/dev.hypha.astra",
    "~/Library/Logs/Astra",
    "~/Library/Preferences/dev.hypha.astra.plist",
  ]
end
`;
}

export async function generateHomebrewCask({ version, arch, dmgPath, outputPath }) {
  const sha256 = await sha256File(dmgPath);
  const cask = renderHomebrewCask({ version, arch, sha256 });
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, cask, 'utf8');
  return { outputPath, sha256 };
}

async function main() {
  const version = process.argv[2] ?? readDistributionVersion();
  const arch = process.argv[3] ?? (process.arch === 'x64' ? 'x64' : 'arm64');
  const dmgPath = process.argv[4] ?? join(rootDir, 'dist', `${distributionArtifactPrefix}-${version}-${arch}.dmg`);
  const outputPath = process.argv[5] ?? join(rootDir, 'dist', 'homebrew', `${astraDistribution.cask}.rb`);
  const result = await generateHomebrewCask({
    version,
    arch,
    dmgPath,
    outputPath,
  });
  console.log(`Astra Homebrew cask generated: ${result.outputPath}`);
  console.log(`sha256=${result.sha256}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
