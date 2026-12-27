class Cox < Formula
  desc "Local web workspace for coding agents"
  homepage "https://doublepi.dev/"
  url "https://registry.npmjs.org/@doublepi123/cox/-/cox-0.2.121.tgz"
  sha256 "c11a0fc39207b1f1bb3ea229c7f10907c6bb1190e250237e3cfe44461ad157b1"
  license "MIT"

  on_macos do
    on_intel do
      resource "node-intel" do
        url "https://nodejs.org/dist/v26.15.1/node-v26.15.1-darwin-x64.tar.gz"
        sha256 "e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32"
      end
    end
    on_arm do
      depends_on "node"
    end
  end

  on_linux do
    depends_on "node"
  end

  def install
    if OS.mac? && Hardware::CPU.intel?
      (libexec/"runtime").install resource("node-intel")
      node_bin = libexec/"runtime/bin"
      ENV.prepend_path "PATH", node_bin
      system "npm", "install", "--global", "--prefix=#{libexec}", "--ignore-scripts",
             "--min-release-age=1", "--no-audit", "--no-fund", cached_download
    else
      node_bin = Formula["node"].opt_bin
      system "npm", "install", *std_npm_args, "--ignore-scripts"
    end
    system "node", libexec/"lib/node_modules/@doublepi123/cox/postinstall.mjs"
    (bin/"cox").write_env_script libexec/"bin/cox",
                                 PATH: "#{node_bin}:$PATH",
                                 COX_UPDATES_MANAGED_BY: "Homebrew"
  end

  test do
    ENV["COX_HOME"] = testpath/".cox"
    ENV.prepend_path "PATH", libexec/"runtime/bin" if OS.mac? && Hardware::CPU.intel?
    assert_match version.to_s, shell_output("#{bin}/cox --version")
    assert_match "--no-browser", shell_output("#{bin}/cox --help")
    cd libexec/"lib/node_modules/@doublepi123/cox" do
      system "node", "-e", <<~JS
        const pty = require("node-pty").spawn("/bin/echo", ["cox"]);
        let output = "";
        pty.onData(data => output += data);
        pty.onExit(({ exitCode }) => {
          if (exitCode !== 0 || output.trim() !== "cox") process.exitCode = 1;
        });
      JS
    end
  end
end
