require "digest"
require "json"
require "rubygems/version"

STABLE = /\A(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\z/

def update(path, pattern, version)
  source = File.read(path)
  match = source.match(pattern) or abort "Missing version in #{path}"
  current = match[1]
  abort "Refusing downgrade from #{current} to #{version}" if Gem::Version.new(version) < Gem::Version.new(current)

  result = yield source[0...match.begin(1)] + version + source[match.end(1)..]
  return if result == source

  abort "Release contents changed at #{current}" if version == current
  File.write(path, result)
  puts "#{path}: #{current} -> #{version}"
end

def desktop(releases)
  release = releases.reject { |r| r.fetch("draft") || r.fetch("prerelease") }
                    .select { |r| r.fetch("tag_name").start_with?("desktop-v") }
                    .select { |r| STABLE.match?(r["tag_name"].delete_prefix("desktop-v")) }
                    .max_by { |r| Gem::Version.new(r["tag_name"].delete_prefix("desktop-v")) }
  abort "No stable desktop release" unless release
  version = release.fetch("tag_name").delete_prefix("desktop-v")
  base = "https://github.com/doublepi123/cox/releases/download/desktop-v#{version}"
  update("Casks/cox-desktop.rb", /version "([\d.]+)"/, version) do |source|
    { "arm" => "arm64", "intel" => "x64" }.each do |cpu, arch|
      name = "cox-desktop-#{version}-client-only-mac-#{arch}.dmg"
      matches = release.fetch("assets").select { |a| a.fetch("name") == name }
      abort "Expected exactly one #{name}" unless matches.one?
      asset = matches.first
      abort "Invalid asset #{name}" unless asset.fetch("state") == "uploaded" &&
                                         asset.fetch("browser_download_url") == "#{base}/#{name}"
      digest = asset.fetch("digest").to_s
      abort "Invalid SHA256 for #{name}" unless /\Asha256:[0-9a-f]{64}\z/.match?(digest)
      pattern = /(?<prefix>on_#{cpu} do\s+sha256 ")[0-9a-f]{64}/
      hash = digest.delete_prefix("sha256:")
      abort "Missing #{cpu} checksum" unless source.sub!(pattern, "\\k<prefix>#{hash}")
    end
    source
  end
end

def cli(package, archive)
  version = package.fetch("version")
  abort "Invalid CLI release" unless package.fetch("name") == "@doublepi123/cox" && STABLE.match?(version)
  url = "https://registry.npmjs.org/@doublepi123/cox/-/cox-#{version}.tgz"
  abort "Unexpected registry tarball" unless package.dig("dist", "tarball") == url
  integrity = "sha512-#{Digest::SHA512.file(archive).base64digest}"
  abort "npm integrity mismatch" unless package.dig("dist", "integrity") == integrity
  update("Formula/cox.rb", %r{/-/cox-([\d.]+)\.tgz}, version) do |source|
    hash = Digest::SHA256.file(archive).hexdigest
    abort "Missing CLI checksum" unless source.sub!(/sha256 "[0-9a-f]{64}"/, "sha256 \"#{hash}\"")
    source
  end
end

metadata = JSON.parse(File.read(ARGV.fetch(1), encoding: "UTF-8"))
case ARGV.fetch(0)
when "desktop" then desktop(metadata)
when "cli" then cli(metadata, ARGV.fetch(2))
else abort "Expected desktop or cli"
end
