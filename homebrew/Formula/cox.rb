class Cox < Formula
  desc "Local web workspace for coding agents"
  homepage "https://doublepi.dev/"
  url "https://registry.npmjs.org/@doublepi123/cox/-/cox-0.2.121.tgz"
  sha256 "c11a0fc39207b1f1bb3ea229c7f10907c6bb1190e250237e3cfe44461ad157b1"
  license "MIT"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args, "--ignore-scripts"
    system "node", libexec/"lib/node_modules/@doublepi123/cox/postinstall.mjs"
    (bin/"cox").write_env_script libexec/"bin/cox",
                                 PATH: "#{Formula["node"].opt_bin}:$PATH",
                                 COX_UPDATES_MANAGED_BY: "Homebrew"
  end

  test do
    ENV["COX_HOME"] = testpath/".cox"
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
