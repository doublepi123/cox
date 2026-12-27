require "digest"
require "fileutils"
require "json"
require "open3"
require "tmpdir"

def run_update(channel, metadata, error: nil)
  path = channel == "cli" ? "Formula/cox.rb" : "Casks/cox-desktop.rb"
  original = File.read(path)
  File.write("metadata.json", JSON.generate(metadata))
  output, status = Open3.capture2e(RbConfig.ruby, "#{__dir__}/update.rb", channel, "metadata.json", "package.tgz")
  result = File.read(path)
  if error
    abort "Expected #{error}, got #{output}" if status.success? || !output.include?(error)
    abort "Rejected update changed #{path}" unless result == original
  elsif !status.success?
    abort output
  end
  result
end

Dir.mktmpdir do |dir|
  FileUtils.cp_r(%w[Casks Formula], dir)
  Dir.chdir(dir) do
    version = "999.10.0"
    File.write("package.tgz", "release")
    dist = {
      tarball: "https://registry.npmjs.org/@doublepi123/cox/-/cox-#{version}.tgz",
      integrity: "sha512-#{Digest::SHA512.base64digest("release")}",
    }
    package = { name: "@doublepi123/cox", version: version, dist: dist }
    updated = run_update("cli", package)
    abort "CLI hash not updated" unless updated.include?(Digest::SHA256.hexdigest("release"))
    abort "CLI not idempotent" unless run_update("cli", package) == updated
    File.write("package.tgz", "tampered")
    run_update("cli", package, error: "integrity mismatch")
    dist[:integrity] = "sha512-#{Digest::SHA512.base64digest("tampered")}"
    run_update("cli", package, error: "contents changed")

    assets = %w[arm64 x64].map do |arch|
      name = "cox-desktop-#{version}-client-only-mac-#{arch}.dmg"
      {
        name: name, state: "uploaded", digest: "sha256:#{Digest::SHA256.hexdigest(arch)}",
        browser_download_url: "https://github.com/doublepi123/cox/releases/download/desktop-v#{version}/#{name}",
      }
    end
    release = { tag_name: "desktop-v#{version}", draft: false, prerelease: false, assets: assets }
    run_update("desktop", [release.merge(assets: assets.take(1))], error: "Expected exactly one")
    older = release.merge(tag_name: "desktop-v999.9.0")
    preview = release.merge(tag_name: "desktop-v999.11.0", prerelease: true)
    original = File.read("Casks/cox-desktop.rb")
    updated = run_update("desktop", [preview, older, release])
    abort "Unexpected change outside desktop version and checksums" unless
      updated.lines.reject { |line| line.match?(/^\s+(version|sha256) "/) } ==
      original.lines.reject { |line| line.match?(/^\s+(version|sha256) "/) }
    hashes = updated.scan(/sha256 "([a-f0-9]+)"/).flatten
    abort "Wrong architecture hashes" unless hashes == %w[arm64 x64].map { |arch| Digest::SHA256.hexdigest(arch) }
    run_update("desktop", [older], error: "Refusing downgrade")
    assets.last[:browser_download_url] = "https://example.invalid/other.dmg"
    run_update("desktop", [release], error: "Invalid asset")
  end
end

puts "PASS: release selection, integrity, architecture pairing and rollback protection"
