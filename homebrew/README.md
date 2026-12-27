# Cox for Homebrew

[中文](#中文) · [Cox](https://doublepi.dev/) · [Releases](https://github.com/doublepi123/cox/releases)

On first install with Homebrew 7+, add the tap and trust **only the package
you want** before `brew info` or `brew install`. Adding a tap alone does not
grant trust. On older versions that support `brew trust`, use the same steps.
If `brew command trust` reports an unknown command, omit only the trust line.
See [Homebrew's tap trust guide](https://docs.brew.sh/Tap-Trust).

## Desktop (macOS)

```sh
brew tap doublepi123/tap
brew trust --cask doublepi123/tap/cox-desktop
brew install --cask doublepi123/tap/cox-desktop
```

Open **Cox** in Applications. The Apple Silicon and Intel downloads include Node
and npm. Your first local session needs internet access to install the backend.
Connecting to a remote HTTPS server does not install one. No CLI formula is needed.
If you already have a manually installed Cox.app, quit it and move that copy
out of Applications before installing. Do not disable Gatekeeper.

Use the in-app client updater or quit Cox and run:

```sh
brew update
brew upgrade --cask --greedy doublepi123/tap/cox-desktop
```

## CLI (macOS and Linux)

If `command -v cox` already finds a global npm install, stop that server and run
`npm uninstall --global @doublepi123/cox` using the npm that installed it first.
Do not force-link over an existing executable.

```sh
brew tap doublepi123/tap
brew trust --formula doublepi123/tap/cox
brew install doublepi123/tap/cox
cox --version
cox
```

Homebrew manages CLI upgrades. On Intel Macs, the formula installs a private
copy of the official Node runtime because Homebrew no longer ships Intel Mac
Node bottles. Other platforms use Homebrew's Node. Stop the running CLI, then run
`brew update` and `brew upgrade doublepi123/tap/cox`. Restart `cox` afterwards.
This does not change the desktop client's separate backend.

## Uninstall

Quit the app or stop the server first. Run only the command for the package you installed.
Both leave `~/.cox` intact, including conversations and credentials.

```sh
brew uninstall --cask doublepi123/tap/cox-desktop
brew uninstall --formula doublepi123/tap/cox
```

## 中文

Homebrew 7+ 首次使用时，添加仓库并只信任要安装的包，再运行 `brew info` 或 `brew install`。仅添加仓库不等于信任。支持 `brew trust` 的旧版也按此操作；如果 `brew command trust` 提示命令不存在，只跳过 `brew trust` 那一行。

Mac 桌面版：

```sh
brew tap doublepi123/tap
brew trust --cask doublepi123/tap/cox-desktop
brew install --cask doublepi123/tap/cox-desktop
```

命令行版（macOS 或 Linux）：

```sh
brew tap doublepi123/tap
brew trust --formula doublepi123/tap/cox
brew install doublepi123/tap/cox
```

- **Mac 桌面版**：如已手动安装，请先退出并移走旧的 `Cox.app`。打开「应用程序」中的 Cox，第一次使用本地模式需要联网下载后端。只连接远程服务器则无需下载。无需另装 CLI。
- **命令行版**：安装后运行 `cox`。如果已有 npm 全局安装，先停止服务，用原来的 npm 执行 `npm uninstall --global @doublepi123/cox`，不要强制覆盖。
- **Intel Mac**：Homebrew 不再提供 Intel Mac 的 Node 预编译包，CLI 会安装独立的 Node 官方运行时，不会替换系统的 Node。
- **升级**：先执行 `brew update`。命令行版停止服务后运行 `brew upgrade doublepi123/tap/cox`，再重新启动。桌面版可在应用内更新，也可退出后运行 `brew upgrade --cask --greedy doublepi123/tap/cox-desktop`。
- **卸载**：退出后按上方 **Uninstall** 选择对应命令。卸载不会删除 `~/.cox` 中的会话和凭据。
