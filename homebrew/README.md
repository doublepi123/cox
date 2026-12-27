# Cox for Homebrew

[中文](#中文) · [Cox](https://doublepi.dev/) · [Releases](https://github.com/doublepi123/cox/releases)

These commands target the public `doublepi123/homebrew-tap` repository.
If the tap is not yet available, use the [upstream installation guide](https://github.com/doublepi123/cox#quick-start-npm).

## Desktop (macOS)

```sh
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

以下命令适用于公开的 `doublepi123/homebrew-tap`。如果仓库尚未开放，请先使用[原安装方式](https://github.com/doublepi123/cox/blob/main/README.zh-CN.md)。

- **Mac 桌面版**：`brew install --cask doublepi123/tap/cox-desktop`。如已手动安装，请先退出并移走旧的 `Cox.app`。打开「应用程序」中的 Cox，第一次使用本地模式需要联网下载后端。只连接远程服务器则无需下载。无需另装 CLI。
- **命令行版**：`brew install doublepi123/tap/cox`，然后运行 `cox`。如果已有 npm 全局安装，先停止服务，用原来的 npm 执行 `npm uninstall --global @doublepi123/cox`，不要强制覆盖。
- **Intel Mac**：Homebrew 不再提供 Intel Mac 的 Node 预编译包，CLI 会安装独立的 Node 官方运行时，不会替换系统的 Node。
- **升级**：先执行 `brew update`。命令行版停止服务后运行 `brew upgrade doublepi123/tap/cox`，再重新启动。桌面版可在应用内更新，也可退出后运行 `brew upgrade --cask --greedy doublepi123/tap/cox-desktop`。
- **卸载**：退出后按上方 **Uninstall** 选择对应命令。卸载不会删除 `~/.cox` 中的会话和凭据。
