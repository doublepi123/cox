cask "cox-desktop" do
  arch arm: "arm64", intel: "x64"

  version "0.2.61"
  on_arm do
    sha256 "2bdbe0cb3d6ccda3870df4e27d7f9cb807c8f83e6bfecda603933d6777dd4afb"
  end
  on_intel do
    sha256 "8c0e41ae84bd2ddae46bec24e3d10d8b82561ece66733b0f8611350c319032a5"
  end

  url "https://github.com/doublepi123/cox/releases/download/desktop-v#{version}/cox-desktop-#{version}-client-only-mac-#{arch}.dmg",
      verified: "github.com/doublepi123/cox/"
  name "Cox"
  desc "Desktop workspace for coding agents"
  homepage "https://doublepi.dev/"

  livecheck do
    url :url
    regex(/^desktop-v(\d+\.\d+\.\d+)$/i)
    strategy :github_releases
  end

  auto_updates true

  app "Cox.app"

  caveats <<~EOS
    The first local session installs the Cox backend from npm and needs internet access.
    Connecting to a remote server does not install a local backend.
  EOS
end
