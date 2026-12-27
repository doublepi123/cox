# Cox for Homebrew

[中文](#中文) · [Cox](https://doublepi.dev/) · [Releases](https://github.com/doublepi123/cox/releases)

Use the full name below. Homebrew requires [tap trust](https://docs.brew.sh/Tap-Trust)
by default since 6.0. A fully qualified install trusts only the named package.
No separate `brew tap` or `brew trust` is needed for a normal install.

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

## If Homebrew refuses to load a package

For `brew info` before installation, short names, or an “untrusted tap”
error, run `brew tap doublepi123/tap` and choose **only one** command:

- Desktop: `brew trust --cask doublepi123/tap/cox-desktop`
- CLI: `brew trust --formula doublepi123/tap/cox`

Retry the original command. On older versions without `brew trust`, use the
fully qualified install directly. Do not disable trust or trust the whole tap.

## Uninstall

Quit the app or stop the server first. Run only the command for the package you installed.
Both leave `~/.cox` intact, including conversations and credentials.

```sh
brew uninstall --cask doublepi123/tap/cox-desktop
brew uninstall --formula doublepi123/tap/cox
```

## 中文

Homebrew 从 6.0 起默认要求信任。直接用下方完整包名安装时，只会信任指定的包，无需事先执行 `brew tap` 或 `brew trust`。

Mac 桌面版：

```sh
brew install --cask doublepi123/tap/cox-desktop
```

命令行版（macOS 或 Linux）：

```sh
brew install doublepi123/tap/cox
```

如果安装前要运行 `brew info`、使用短名或遇到 `untrusted tap`，先执行 `brew tap doublepi123/tap`，再按需选择一条命令并重试：

- 桌面版：`brew trust --cask doublepi123/tap/cox-desktop`
- 命令行版：`brew trust --formula doublepi123/tap/cox`

旧版没有 `brew trust` 时直接用完整包名安装。无需关闭信任检查或信任整个仓库。

- **Mac 桌面版**：如已手动安装，请先退出并移走旧的 `Cox.app`。打开「应用程序」中的 Cox，第一次使用本地模式需要联网下载后端。只连接远程服务器则无需下载。无需另装 CLI。
- **命令行版**：安装后运行 `cox`。如果已有 npm 全局安装，先停止服务，用原来的 npm 执行 `npm uninstall --global @doublepi123/cox`，不要强制覆盖。
- **Intel Mac**：Homebrew 不再提供 Intel Mac 的 Node 预编译包，CLI 会安装独立的 Node 官方运行时，不会替换系统的 Node。
- **升级**：先执行 `brew update`。命令行版停止服务后运行 `brew upgrade doublepi123/tap/cox`，再重新启动。桌面版可在应用内更新，也可退出后运行 `brew upgrade --cask --greedy doublepi123/tap/cox-desktop`。
- **卸载**：退出后按上方 **Uninstall** 选择对应命令。卸载不会删除 `~/.cox` 中的会话和凭据。
