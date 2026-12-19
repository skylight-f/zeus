cask "astra" do
  version "0.4.57"
  sha256 "cc8432312b1a02f3aa720431945438ce62802107f3a67fe6b503aba9dcc030ac"

  url "https://github.com/skylight-f/Astra/releases/download/#{version}/Astra-#{version}-arm64.dmg"
  name "Astra"
  desc "Local-first AI development workbench"
  homepage "https://github.com/skylight-f/Astra"

  depends_on :macos
  depends_on arch: :arm64

  app "Astra.app"

  uninstall quit: "dev.hypha.astra"

  zap trash: [
    "~/Library/Application Support/Astra",
    "~/Library/Caches/dev.hypha.astra",
    "~/Library/Logs/Astra",
    "~/Library/Preferences/dev.hypha.astra.plist",
  ]
end
