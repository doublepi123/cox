<p align="center">
  <img src="apps/web/public/cox.svg" width="96" height="96" alt="Cox 图标" />
</p>

# Cox

[English](README.md) | 简体中文

[项目官网](https://doublepi.dev/) · [CoCode](https://doublepi.dev/cocode/)

Cox 是一个面向编码智能体的 Web 界面和桌面客户端，派生自 [T3 Code](https://github.com/pingdotgg/t3code)，起点是 `doublepi123/t3code` 复刻中的提交 `0102f07afb`。

在你的电脑上运行服务端，就能在浏览器中操控本机安装的编码智能体。你的项目、对话历史、凭据和检查点都保存在本地的 Cox 数据目录中。

## 项目主页

产品主页是 [doublepi.dev](https://doublepi.dev/)，[CoCode 介绍页](https://doublepi.dev/cocode/)（Android，iOS 为实验版）也位于同一个 GitHub Pages 站点。中英双语网站的源码位于 [`site/`](site/README.md)，包含响应式的功能展示、示意性的工作台界面和可复制的安装命令。网站独立于本地 Cox 应用，不托管智能体，也不存放用户数据。运行 `pnpm pages:test` 和 `pnpm pages:build` 可以校验并构建网站。账号主页及可选项目 Pages 的部署方法见[网站部署指南](site/README.md#account-homepage)（英文）。

## 通过 Homebrew 快速开始

从 [Cox Tap](https://github.com/doublepi123/homebrew-tap#中文) 选择一种安装方式即可。
Homebrew [从 6.0 起默认要求信任](https://docs.brew.sh/Tap-Trust)。直接用下方完整包名安装时，只会自动信任指定的包。

**Mac 桌面版（Apple Silicon 或 Intel）**：安装后从「应用程序」打开 Cox。首次使用本地模式时会联网从 npm 下载后端，无需另装命令行版或 Node.js。

```sh
brew install --cask doublepi123/tap/cox-desktop
```

**命令行版（macOS 或 Linux）**：如果之前用 npm 全局安装过 Cox，请先停止 Cox，并用原来的 npm 执行 `npm uninstall --global @doublepi123/cox`。

```sh
brew install doublepi123/tap/cox
cox
```

如果安装前要运行 `brew info`、使用短名或遇到 `untrusted tap`，先执行 `brew tap doublepi123/tap`，再按需选择 `brew trust --cask doublepi123/tap/cox-desktop`（桌面版）或 `brew trust --formula doublepi123/tap/cox`（命令行版），然后重试。没有 `brew trust` 的旧版直接使用上面的完整安装命令。

升级前先退出 Cox 并执行 `brew update`。命令行版运行 `brew upgrade doublepi123/tap/cox`，桌面版运行 `brew upgrade --cask --greedy doublepi123/tap/cox-desktop`，也可以在应用内更新桌面版。

## 通过 npm 快速开始

公开的 npm 包是 [`@doublepi123/cox`](https://www.npmjs.com/package/@doublepi123/cox)。请使用 Node.js `26.15.1`（CI 中测试的版本）和 npm。无需检出源码，也无需 pnpm：这个包已经包含构建好的浏览器界面和本地服务端。

```sh
npm install --global @doublepi123/cox@latest
cox
```

也可以不全局安装，直接运行最新版本：

```sh
npx @doublepi123/cox@latest
```

### 首次运行

1. 保持终端运行。Cox 会启动一个只监听本机回环地址的服务端，并打开浏览器。如果浏览器没有打开，请按照终端中打印的本地地址和认证说明操作；不要分享认证链接或令牌。
2. 在**设置**中配置一个受支持的提供商。基于 CLI 的提供商需要在本机安装其智能体 CLI 并完成认证；安装 Cox 不会顺带安装所有智能体，也不包含模型订阅或 API 额度。
3. 添加本地项目目录，新建对话，选择提供商和模型，然后发送消息。

Cox 的数据默认保存在 `~/.cox`。请妥善保管这个目录，不要让他人访问：其中保存着本地状态，包括对话历史和凭据。Cox 不会从 `~/.t3` 迁移数据。

### 常用命令

```sh
cox --help
cox --version
cox --no-browser
cox --host 127.0.0.1 --port 3773
cox --home-dir "$HOME/.cox-test" --port 3774
```

请以服务端打印的地址为准，不要假定端口固定不变。`--no-browser` 只是不再自动打开浏览器，本地认证仍然有效。`--home-dir` 用于指定单独的数据目录，适合用来搭建隔离的测试安装。

### 升级

先等智能体完成正在进行的轮次，再停止 Cox（在终端中运行时按 `Ctrl+C`）。[通过 Homebrew 安装](#通过-homebrew-快速开始)的用户请用 `brew upgrade` 更新。通过 npm 全局安装的用户运行：

```sh
npm install --global @doublepi123/cox@latest
cox --version
cox
```

沿用相同的数据目录和启动参数，即可保留现有的工作区。升级前，请在服务端停止的状态下备份 Cox 数据目录。如果你用服务管理器来管理 Cox，请更新该服务实际使用的那份安装，并通过服务管理器重启，不要另外再启动一个服务端。

请允许 npm 运行安装脚本，以便 Cox 为运行时依赖打补丁。如果原生依赖没有可用的预编译二进制文件，可能需要在本机安装 C/C++ 构建工具链。全局安装后如果找不到 `cox` 命令，请检查 npm 的全局可执行文件目录是否在 `PATH` 中，或者改用上面的 `npx` 命令。

### Linux：用 systemd 用户服务运行 Cox

要在**设置 → 关于**中更新服务，请先用 npm 全局安装 Cox，并以普通用户身份运行服务。先停止使用同一数据目录的终端实例，再查看可执行文件路径并创建配置目录：

```sh
command -v node npm cox
mkdir -p ~/.config/systemd/user
```

将以下内容保存为 `~/.config/systemd/user/cox.service`。把 `/usr/bin/node` 和 `/usr/local/bin/cox` 换成上面查到的绝对路径。systemd 不会加载 shell 启动脚本，请把 Node、npm 和智能体 CLI 所在的目录加入 `PATH`。

```ini
[Unit]
Description=Cox server

[Service]
Type=exec
WorkingDirectory=%h
Environment=COX_HOME=%h/.cox
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/node /usr/local/bin/cox --host 127.0.0.1 --port 3773 --no-browser
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=default.target
```

示例仅监听本机 `http://127.0.0.1:3773`。如需远程访问，请使用 HTTPS，并在通过反向代理对外提供服务**之前**设置 `COX_AUTH_PASSWORD`。例如，在 `[Service]` 下添加 `EnvironmentFile=%h/.config/cox.env`，将 `COX_AUTH_PASSWORD=…` 写入该文件（权限设为 `0600`，省略号替换为高强度随机密码）。不要把密码写进服务文件或命令行。

```sh
systemctl --user daemon-reload
systemctl --user enable --now cox.service
systemctl --user status cox.service
```

Cox 必须是服务的主进程，避免使用 `npm start`、`npx` 或常驻的 shell 包装脚本。若使用其他服务名，请在对应的 `[Service]` 下设置 `Environment=COX_LOCAL_SERVICE_UPDATE_UNIT=my-cox.service`，然后重启服务。若由宿主（如 `CoCode`）管理升级，将 `COX_UPDATES_MANAGED_BY` 设为宿主名称即可关闭 Cox 自身的更新检查。

在**设置 → 关于**中检查更新。Cox 会下载并校验官方 npm 包，通过 `90-cox-update.conf` 切换启动入口，保留工作目录、环境变量和启动参数。等当前任务完成后再确认重启。若新版未通过健康检查，Cox 会恢复原启动命令。涉及数据库结构升级时，Cox 会强制备份数据库，并在停服后再做一次快照，供升级失败时恢复。若要改回手动管理 npm 安装，请移除 Cox 生成的 `90-cox-update.conf`，重新加载配置并重启服务。

**更新回滚并提示 `Conflicting drop-in files` 时**，先查看生效的启动命令和配置文件加载顺序：

```sh
systemctl --user show cox.service -p DropInPaths -p ExecStart
```

systemd 按文件名顺序加载补充配置。请把默认的 `ExecStart` 写在 `cox.service` 主文件中，或放在排在 `90-cox-update.conf` **之前**的文件里。例如，若 `cox.service.d/npm-runtime.conf` 将启动命令重置为旧版 npm 入口，请在原目录将它改名为 `10-npm-runtime.conf`。保留认证配置和 Cox 生成的更新文件。执行 `systemctl --user daemon-reload`，再次核对顺序，然后回到**设置 → 关于**重试。

## 项目范围

- Web 界面，以及本地的 Node HTTP/WebSocket 服务端。
- 本地智能体提供商、项目、对话、流式聊天、终端会话、Git/工作树和检查点。
- 提供 macOS / Windows Electron 桌面客户端、面向 iOS 17+ 与 Android 8+ 轻量版的纯远程客户端 [Cox Mobile](apps/mobile/README.md)（`@cox/mobile`），以及在手机本地运行 Linux 环境的独立 Android 应用 [CoCode](docs/mobile-cocode-interop.md)（`io.cocode.app`）。
- 桌面端与移动端均可直连用户自行部署的 Cox 服务端；不包含云账号、T3 Connect、隧道服务、托管应用、服务发现、跨服数据聚合或托管远程环境。
- 不使用上游的发布/更新服务，也不会自动从 T3 安装中迁移数据。

默认本地运行不代表离线推理。智能体提供商仍会使用各自配置的模型服务，Git 集成也可能访问你配置的代码托管平台。提供商认证和本地凭据存储功能仍然保留。

## 界面语言

Cox 支持简体中文和英文。首次打开时，界面会跟随设备或浏览器中受支持的语言偏好：偏好中文时显示中文，其他语言则回退到英文。语言设置只影响 Cox 自身的界面，不影响项目文件、智能体回复、终端输出或用户编写的内容。

在**设置 → 常规 → 语言**中可以选择 English、简体中文或“跟随设备语言”。所选语言保存在浏览器中，切换后界面立即更新，草稿不会丢失。设置页面（包括高级选项和根据 schema 生成的提供商字段）也会跟随所选语言。外部提供商的错误信息、原始诊断输出以及提供商提供的模型描述保留原文；翻译的覆盖范围和贡献指南见[本地化说明](apps/web/src/i18n/README.md)（英文）。

## 对话交互

处理中的对话显示在已置顶和活跃对话的上方。**处理中**分组默认展开；你手动展开或折叠后，浏览器会记住这个选择。

智能体运行一轮任务期间发送的消息默认进入队列。需要立即引导时，打开**发送**按钮旁的菜单，选择**立即引导**。如果你之前明确设置过后续消息的行为，该设置会被保留；智能体无法接受引导时，引导不可用。可以上移或下移排队中的消息，调整它们的发送顺序。

对话标题旁的圆点表示有已完成、但你还没查看的结果。

## 项目任务

先从侧栏打开 **Agent 管理**，不用创建任务就可以配置团队。全局 Agent 在当前服务端的项目间通用，项目 Agent 只在本项目可用。账号和模型连接仍在**设置 → 提供商**配置。新建任务时可选负责人，在**活动**中可直接派活，创建工作流时可选起草 Agent。

先连接提供商，再点**默认团队**预览并安装八个全局岗位：统筹、代码探查、文档调研、架构诊断、开发修复、界面设计、代码审查、质量验收。安装前检查各岗位的模型和权限。已有岗位不会重复安装；原版旧团队需勾选**升级未修改的旧版预设**才会替换，保留成员 ID 和任务指派，原本完全访问的统筹改为受监督。修改过职责或快捷操作的旧成员留给你手动处理。安装不执行任务。

也可以点**添加 Agent**单独选择团队岗位、通用预设或**自定义**。通用预设优先选择可用的 Codex，默认**完全访问**，允许执行命令和编辑文件而无需逐次确认。八岗预设按已连接模型匹配，开发和界面岗位优先完全访问，其余优先受监督。可在**执行设置**调整权限。切换预设保留手选的模型和权限。

新 Agent 默认选**全部技能**，按需使用当前项目和提供商已启用的技能，以后新增技能也不必重新勾选。若要每次都指定某些技能，切到**自选技能**搜索并勾选，最多指定 12 项。已有 Agent 的自选列表保持不变。权限、工作区、并发上限和用量提醒在**执行设置**里。

从侧栏**任务**或手机**工具 → 项目任务**进入。可以查看单个项目，也可以在**所有项目**中查看当前服务端的任务。跨项目新建时先选项目。**仅保存**不会启动智能体。列表和看板中的标题都打开同一份任务详情。对话里的**执行步骤**只表示本轮工作进度，不会自动变成项目任务。

新建或编辑任务时，点回形针选文件，也可以粘贴截图、拖入文件。手机上可选相册、拍照或文件。在**任务详情**增删附件后点**保存**。任务原件保存在本机服务端，不写入共享仓库，也不会随关联对话删除。直接执行、起草对话和团队协作会携带任务附件。只想把文件发给某个人时，在**活动**中随留言或单次请求附上即可，不会自动带到以后每次执行。单个任务文件上限 50 MiB，支持的图片按 10 MiB 上限处理。

在**任务详情**里关联计划、笔记或决策。计划里可以新建任务、关联已有任务，或查看这个计划的全部任务。依赖项必须属于同一计划。在**活动**里对回复、留言或工作流结果选择**保存结果**，检查内容后存为关联笔记或决策。解除关联不会删除原文。侧栏**待处理**可以直达需要验收的任务、原对话或工作流运行记录。

### 团队执行

启用工作流后，进入任务的**活动 → 多角色协作与工作流**。自动模式根据任务内容推荐流程，优先选用项目内可用岗位，再找全局成员。点**预览协作**核对名单、权限、模型和调用上限，确认后点**启动协作**。预设流程在同一工作区交接；要使用独立工作树或自定义人员顺序，选手动模式。

- **快速处理**仅派开发；**标准**依次开发、代码审查、质量验收；**界面设计**由设计岗位实现、QA 验收。**复杂任务**还允许统筹在预览名单内选择探查、架构、调研等专家。复核提出修改且预算够时，交回原实现岗位再做一轮并重新检查；第二轮不通过就交由人决定。
- **多模型会审**由受监督的领队提出问题并汇总。至少两个受监督席位使用不同模型，互不读取对方的意见。会审不代表已验收。投票席位不自动换模型。
- 调用上限默认 16、最多 24，包含备用尝试和返工。会审并发默认 2、最多 4。可选美元上限使各步串行，在下一次调用前检查已上报费用，费用未知或达到上限即停止；不能截断在途请求。备用链最多三个模型，仅对确认未启动的模型或提供商不可用错误切换，不重放已执行的操作。团队线程不能再用 Cox 派发工作。

团队面板根据当前任务和本项目最近最多 30 条其他运行记录，按成员分别显示执行成功、返工或复查、独立验收、耗时、上报和估算费用。预览时仅在已配置的模型间调整顺序，双方各至少有三次样本且表现足够好才调整，不改保存的配置。手动组队不重排。

确认完成或批准任务时，最近一次团队运行若有通过的独立复核和有效经验，Cox 会在项目内保存关联决策。后续预设流程最多引用三条相关经验，仅供参考。任务重新打开、决策解除关联或内容被改写后，不再直接复用原结论。

## 项目知识

点击对话顶部的书本图标打开**项目知识**（小屏手机上在**工具**菜单中），或在**项目设置 → 知识**中为相应的检出目录选择**管理知识**。你可以跨类别搜索条目，也可以将对话消息保存为笔记，或保存智能体提出的计划，保留返回原对话的链接。

- **对话上下文。** 打开笔记、决策或计划，将其固定到当前对话的上下文。之后在该对话发送普通消息时，Cox 会附上摘录供智能体参考。斜杠命令、访客对话、委派任务和定时任务不会自动附带这些内容。
- **记忆维护。** 在「项目知识 → 记忆 → 项目 → 记忆维护」中选择一个智能体、模型和推理强度，供维护和提取共用。只有绑定到 Cox 模型服务的提供商实例可用。

  **智能体维护**会在项目根目录以默认模式启动一个具有完全访问权限的普通会话，让智能体通过项目知识工具直接读取和编辑项目记忆。智能体拥有该会话可用的常规工具，包括运行命令和编辑文件，并以对话摘要报告更改。每次运行最多 8 轮。它不会生成预览或批量撤销记录，如需检查编辑内容，请查看对应会话。所选服务会收到记忆文本以及智能体读取或使用的项目文件和工具输出；每轮可能产生模型费用，并适用服务提供商的隐私条款。不包含个人记忆。远程模型服务须使用 HTTPS。如果运行失败，可使用面板中的运行 ID 查看服务端诊断。

  **计划**默认关闭。Cox 运行期间，服务端每 5 分钟检查一次，按每天、每周或新增 20 条记忆触发。计划运行会自动启动，并可能产生费用。以旧版只读智能体模式保存的计划会保持关闭，直到你重新允许该智能体并保存计划。新保存的计划会自动运行。

  **本地查重**不需要智能体。Cox 在本地比较项目记忆，仅建议完全重复的条目，不会向模型发送记忆文本。你可以预览每项建议并应用所选更改，或选择仅自动合并完全重复的记忆。忽略的建议不会应用。相关记忆状态未变化时，撤销可恢复最近一次应用的本地批次。

  **自动提取项目记忆**与维护相互独立，以不使用工具的单轮次运行。可分别开启新对话提取或每周历史回顾，两项默认关闭。Cox 运行期间每 5 分钟检查一次，每批最多 5 轮。普通用户消息、助手最终回复、相关上一轮文本和符合条件的项目记忆会发给所选模型，可能产生费用，包括失败请求。两种来源共用每项目每日已完成批次额度（UTC 日期，默认 3 次，最多 20 次）。失败或中断的批次保留其位置且不占用该额度；除非更改提取设置，Cox 会等待一小时再重试。提取状态会显示失败原因。不安全或无效条目会被排除，不会丢弃同一响应中的有效事实。新事实保存为项目记忆，绝不会创建个人条目或修改已有记忆。

- **记忆。** **智能体记忆**默认关闭，可在**知识设置**中开启。已有项目保留已保存的设置。项目记忆仅用于当前项目；个人记忆在同一台 Cox 服务端启用了记忆的项目间共享。Cox 只会自动附上标题，并过滤掉疑似指令的记忆。有工具访问权限的智能体可以查询其余记忆的全文。同时开启项目知识工具时，Cox 会要求智能体在你纠正它的做法、说明长期偏好或确认某个做法有效时主动保存记忆。请勿存入密钥等敏感信息。
- **智能体权限。** “项目知识工具”默认开启，与固定条目和记忆开关相互独立。这些工具仅限已添加项目的私有对话使用，不适用于临时对话。`cox_project_knowledge_read` 也能搜索未固定的条目。`cox_project_knowledge_write` 要求完全访问权限、默认交互模式（非计划模式）以及读取时取得的当前版本号。这两个工具不能更改设置、固定条目或切换计划的存储位置。
- **计划。** 在 `## 步骤` 或 `## Steps` 下用 Markdown 复选框跟踪计划步骤。用已就绪的任务起草，或选择改进、实施计划时，Cox 会在当前对话、新对话或可用的新工作树对话中准备草稿，由你检查后发送。

新建条目默认保存在本地。仅在信任仓库及其贡献者时开启仓库存储，将笔记和任务与 `.cox/notes-todos.json` 合并。关闭后，Cox 会将条目复制回本地，保留仓库中的文件。计划单独管理：将计划移至仓库即可通过 `.cox/plans/<uuid>.md` 共享正文。即使未开启笔记共享，Cox 也会读取已有的共享计划。批注、对话链接、固定关系、任务与笔记或决策的关联、执行历史、决策和记忆只保存在本地。Git 可能会忽略 `.cox/`。请逐一检查，只暂存确实要共享的文件。**切勿将整个 `.cox/` 目录或 Cox 运行状态加入 Git。**

## 环境要求

- Node.js `26.15.1`（已测试）；使用已发布的 npm 包需要 npm，源码开发或使用 GitHub Release 归档需要 pnpm `12.14.0`。
- Git，以及在本机配置好的受支持智能体提供商。基于 CLI 的提供商需要安装其智能体 CLI 并完成认证（例如 Codex 或 Claude Code）。
- 如果某个原生依赖没有适用于你平台的预编译二进制文件，可能需要 C/C++ 构建工具链。

## 输入与项目操作

输入框中的行内 Markdown 格式标记现在可以直接编辑：将光标移入格式文本可修改标记，
移出后恢复格式显示。PR 描述中的任务复选框仅在已连接账号和本地连接都允许编辑时保存。

在 **设置 → 对话 → 新项目** 中启用 **按主机目录克隆**，新仓库的默认路径会采用
`基础目录/主机/所有者/仓库`，类似 ghq。默认关闭，不会移动现有检出目录；不安全或本地
URL 保留普通仓库目录名回退。受支持版本的 Claude Code 可以复用当前会话渲染 MCP Apps，
旧 CLI 仍显示普通工具结果，应用内工具调用保留权限校验。

## 托管 Codex 更新

Cox 默认先查询 GitHub Releases。遇到限流或服务不可用时，改用 HTTPS 查询 npm 上的 `@openai/codex`。如果 GitHub 下载失败，Cox 会从 npm 获取同版本、匹配当前平台的安装包。激活前会校验 GitHub 的 SHA-256 或 npm 的 SHA-512，并运行 `codex --version`。完整性校验失败会停止安装。无需安装 npm，也不会执行全局安装。

在 **Cox Server 所在机器**设置环境变量 `COX_CODEX_UPDATE_SOURCE`，可选 `auto`（默认）、`github` 或 `npm`。使用企业镜像时，设置 `COX_CODEX_NPM_REGISTRY`；未设置时依次读取 `npm_config_registry`、`NPM_CONFIG_REGISTRY`，最后使用 `https://registry.npmjs.org/`。修改后重启服务。镜像同时提供程序和校验值，请只使用可信的 HTTPS 镜像，不要在地址中写入凭据。

## 订阅额度与 Codex 速度

在**用量 → 额度**中，只要已连接的提供商报告了相关数据，Cox 就会显示剩余百分比和重置时间。缺少额度数据时，不会被视为额度尚未使用。Cox 目前无法读取 ChatGPT 套餐共享（plan sharing）的剩余额度。仅凭 Cursor SDK/API 凭据，也拿不到 Cox 额度读取所需的控制台令牌；Cox 不会用其他账号的本地登录来代替。对于这些连接，Cox 会说明原因，并提供该提供商用量控制台的链接，请用已连接的账号在那里查看。使用 API 密钥或自定义 API 的连接不会查询 ChatGPT 订阅额度。

### API 网关与自定义模型

在**设置 → 提供商**中打开一个 Codex 或 Claude 实例，配置**API 网关 → API 地址 / API 密钥**。密钥单独保存在本机，不会以明文形式返回给浏览器。对该实例而言，这些设置优先于订阅认证；如果想同时保留 API 连接和订阅连接，请分别使用不同的实例。Codex 网关必须支持 OpenAI Responses API，Claude 网关必须支持 Anthropic Messages API。

保存设置后，在**模型**下选择**从网关刷新模型**。Cox 会读取网关的模型列表接口（包括分页），不会发送需要付费的推理探测请求。模型 ID、名称、上下文上限、推理强度选项和图片输入支持，只有在网关报告时才会填入。许多 `/models` 接口只返回 ID，因此未知的能力会保持未设置。

点击模型的编辑按钮，可以覆盖它的上下文窗口（令牌数）、图片输入支持或推理强度选项。覆盖设置按实例保存，优先于之后的自动发现结果，但不会让上游模型获得它本身不具备的能力。每项覆盖只替换它所设置的值：未设置的值（包括旧版设置保存的空推理强度列表）仍沿用自动发现的值。清除网关设置后，实例会恢复原来的认证配置。已有对话可能需要开启新会话，才能使用更改后的连接设置。

Cox 托管的 Codex 会保留其模型目录报告的速度档位，并把所选档位（包括快速档位 Fast）转发给 app-server。目录里列出某个档位，并不能证明你有权使用；上游服务可能针对特定账号或连接拒绝该档位。Cox 不会悄悄换用其他档位重试。账号目录中的速度选项会补上原生模型发现缺失的部分，但不会丢弃原生模型设置。两个目录都没有报告 Fast 时，Cox 不会提供该选项。

## 模型服务中心

在 **设置 → 模型服务中心** 配置 base URL、API key 和支持的协议，点击 **保存并获取模型**。
模型发现只读取元数据，不发起推理请求；服务未提供模型列表时，可以手动添加和编辑模型。
在 **设置 → Providers** 中，将 Codex、Claude Code、Pi 或 OpenCode 实例绑定到服务，选择模型范围和默认模型。
解除绑定后恢复实例原有的独立配置。

上游密钥和私有请求头存入本地独立凭据存储，agent 使用各自的本地网关凭据。
原生协议直接转发，跨协议请求通过内嵌的 MIT 开源项目
[CLIProxyAPI translator SDK](https://github.com/router-for-me/CLIProxyAPI) 转换，支持 OpenAI Responses、
Chat Completions、Anthropic Messages 和 Gemini，以及流式响应和工具调用。
转换无法赋予模型本身不具备的能力；Responses 跨协议转换需要完整对话输入，不支持跨协议估算 token 数。
集中更新密钥即时生效。修改绑定或模型目录可能重建 agent 会话，请在活跃任务结束后操作。

## 开发

源码构建还需要 Go `1.27.3`。开发时先运行 `node scripts/build-protocol-bridge.ts`，即可使用协议转换；
运行 `pnpm test:protocol-bridge` 验证转换器。`pnpm build` 会自动构建转换器，发布包内置原生二进制，
使用发布包无需安装 Go。构建和协议限制见 [`native/protocol-bridge/README.md`](native/protocol-bridge/README.md)。

```sh
pnpm install
pnpm dev
```

打开 `http://127.0.0.1:5733`，按照服务端打印的本地认证流程操作。开发服务器会把 API 和 WebSocket 请求代理到 `127.0.0.1:4773`；不要设置 `VITE_HTTP_URL` 或 `VITE_WS_URL`。

开发状态隔离保存在当前工作副本的 `.cox/` 中，不会读取 `~/.t3`，也不会从中导入初始数据。如需更改端口，可以在环境变量或 `.env` 中设置 `COX_SERVER_PORT` 和 `COX_WEB_PORT`。`pnpm dev:server` 和 `pnpm dev:web` 可以分别单独运行服务端或前端。

## 生产部署

npm 的安装和升级命令见[通过 npm 快速开始](#通过-npm-快速开始)。

如果使用 GitHub Release，请下载 `cox-v<VERSION>.tar.gz` 和 `SHA256SUMS`，核对校验和后解压归档，再依次运行 `pnpm install --frozen-lockfile` 和 `pnpm start`。发布附件包含预构建的 Web 和服务端代码，但不包含 Node 和依赖。目前首先验证的平台是 Linux x64。详见 [RELEASING.md](RELEASING.md)（英文）。

如果改为从源码检出构建：

```sh
pnpm build
pnpm start
```

本地服务端在同一个源（origin）下同时提供构建好的 Web 应用及其 API。请使用启动时打印的本地浏览器地址。生产数据默认保存在 `~/.cox`；`--home-dir` 可以指定其他 Cox 数据目录。运行 `pnpm --filter cox start --help` 查看命令行选项。

Cox 默认监听本机回环地址，不要把它直接暴露给不受信任的网络。如需从其他设备访问，见[密码登录与远程访问](#密码登录与远程访问)。智能体能够操作文件系统和终端，因此本地认证和来源（Origin）检查始终必不可少。

## 移动端访问与后台通知

### 手机浏览器与主屏幕 PWA（`@t3tools/web`）

配置 `COX_AUTH_PASSWORD` 后，可以通过 Tailscale HTTPS、Cloudflare Tunnel（配合 Cloudflare Access）或 TLS 反向代理，直接在手机或平板浏览器中打开 Cox。针对 `360px-430px` 触控窄屏视口，`@t3tools/web` 会把代码差异（Diff）与预览面板切换为全宽单层抽屉（`<640px` 默认采用单列统一差异视图），在屏幕底部提供单手拇指操作栏（集中放置**对话列表**、**新建对话**、**变更/Diff**、**终端**，以及在 Cox Mobile 内显示的**服务器切换**入口，弹出软键盘时自动收起），并根据可视视口高度约束 `ask_user_question` 提问、工具审批和密钥输入面板，避免软键盘遮挡操作按钮。

各核心工作区均针对触控操作做了适配：Ghostty WASM 终端支持单击生效与双击锁定的 `Ctrl` / `Alt` 粘滞修饰键、剪贴板粘贴、字号缩放与单指纵向回滚；OMO Native 多智能体依赖图在手机上默认展示紧凑波次列表，可一键展开支持双指捏合缩放和单指平移的全屏图谱抽屉；移动端上传大于 `2 MB` 的相机照片时支持客户端压缩，蜂窝网络波动导致 10 分钟签名上传凭证过期时会自动重签重试一次并完整保留输入草稿。在 HTTPS 源下，`/sw.js` 对页面导航严格采用网络优先（`cache: "no-store"`），确保服务端升级后不会因旧缓存引发协议版本不匹配。

### Cox Mobile 原生远程壳（`@cox/mobile`）

[`apps/mobile`](apps/mobile/README.md)（包名 `@cox/mobile`，iOS Bundle ID 与 Android Application ID 均为 `dev.doublepi.cox.mobile`）是面向 **iOS 17+**（基于 `WKWebsiteDataStore(forIdentifier:)`）和 **Android 8+ 轻量版**（基于 `androidx.webkit` `MULTI_PROFILE`，APK 体积小于 `20 MB`）的纯远程客户端。它只用 Capacitor 承载本地连接管理器，不包含本地后端或客户端自更新器；进入工作区后，原生的隔离 WebView 会直接在目标服务器同源地址上加载该服务端自带的配套 Web 界面。

- **多服务器存储隔离与快速切换**：最多在内存中保留 2 个活跃工作区 WebView（LRU 缓存池）并提供原生悬浮 `Servers` 切换球；连接预检（`/.well-known/t3/environment` 与 `/api/auth/session`）会绑定服务器的 `environmentId`，移除服务器时先彻底销毁对应容器的 Cookie 与网页存储。
- **生物识别密码保险箱与 Cloudflare Access 衔接**：`CoxVaultPlugin` 将可选保存的服务器密码存入 Apple Keychain（Face ID / Touch ID）或 Android Keystore `EncryptedSharedPreferences`（`BiometricPrompt`），解锁后仅在原生层请求 `POST /api/auth/browser-session` 并将会话 Cookie 写入对应服务器的隔离存储，绝不向远程网页暴露密码或凭据读取接口。遇到 Cloudflare Access 网关验证时，通过隔离的 `GatewayHandoff` 屏障完成身份提供商登录，回到受信任同源主框架后才重新注入带 256 位随机令牌的受限 `window.__coxMobileShell__` 桥接对象。
- **传输安全策略**：默认要求 `https://`（如 `https://cox.example.com`）；仅当目标服务器启用 `COX_AUTH_PASSWORD` 且用户在单个服务器配置中显式勾选确认后，才允许连接受密码保护的局域网或 Tailscale 明文 HTTP 地址（例如 `http://192.0.2.10:3773`）。
- **构建与验证命令**：在仓库根目录可运行 `pnpm mobile:dev`、`pnpm mobile:build`、`pnpm mobile:test`、`pnpm mobile:smoke` 以及 `pnpm --filter @cox/mobile verify:package`。原生工程构建与侧载说明见 [`apps/mobile/README.md`](apps/mobile/README.md)（英文）。

### 独立 Android 版 `CoCode`（`io.cocode.app`）协同共存

Android 设备可以同时安装轻量的纯远程客户端 `@cox/mobile`（`dev.doublepi.cox.mobile`）与独立版 [`CoCode`](site/cocode/index.html)（`io.cocode.app`），两者包名、签名与数据目录完全独立。如果你的代码仓库和智能体都在电脑、家庭服务器或云主机上，需要体积小巧的多服务器远程驾驶舱，请选择 `@cox/mobile`；如果你想在无需 root、不依赖电脑的情况下直接在 Android 手机本地通过 Alpine Linux / PRoot 运行 Cox 服务端（`127.0.0.1:3773`）与各类智能体 CLI（同时兼顾远程连接），请选择 `CoCode`。两款客户端共享同一套 Android WebView 安全边界：强制要求 `MULTI_PROFILE` 并在系统 WebView 过旧时安全拦截展示 `IsolationPanel`（提供浏览器打开入口，绝不回退到全局默认 `CookieManager`）、Cloudflare Access `GatewayHandoff` 隔离验证、逐跳校验同源的带 Cookie 文件下载以及 `environmentId` 身份固定。完整对比与 `coxMobileShell` 桥接协议说明见 [`docs/mobile-cocode-interop.md`](docs/mobile-cocode-interop.md)（英文）。

### 后台智能体通知（`/settings/notifications`）

手机锁屏或切到后台后，系统会在数秒内挂起页面 WebSocket。你可以在 **设置 → 通知**（`/settings/notifications`，对应受认证保护的 `/api/notifications/*` 接口）中配置零官方云端的后台提醒：

- **自托管 Web Push（RFC 8291 / 8292 VAPID）**：Cox 不提供任何 Cox 官方云中转或账号服务。你的 Cox 服务端在本地自动生成并持久化 P-256 VAPID 密钥对，使用浏览器订阅中的 P-256 公钥对通知内容进行端到端加密（`aes128gcm`），并将密文直接提交给浏览器自带的标准推送端点（如 Apple、Google 或 Mozilla 推送服务），推送通道仅转发不透明密文、无法读取明文内容。浏览器 Web Push 要求通过 HTTPS 访问；在 iOS 16.4+ Safari 上，还需要先将 Cox 页面“添加到主屏幕”以独立 PWA 模式打开。
- **加固防 SSRF 的出站 Webhook**：最多可配置 10 个 **Bark**、**Telegram Bot**、**Ntfy** 或带 `X-Cox-Signature-256` HMAC-SHA256 签名的**通用 JSON** 通知通道。出站 Webhook 不依赖浏览器推送环境，适用于 `@cox/mobile`、`CoCode` 以及纯 HTTP 局域网部署（勾选**允许专用网络 HTTP** 后可调用内网 `http://` 地址，同时依然拦截本服务自身端口、链路本地/云元数据网段及一切 HTTP 重定向）。在 iOS 上推荐使用 **Bark**，即使 Cox 服务端运行在纯 HTTP 内网环境中，也能收到带会话直达深链的 `timeSensitive` 原生即时推送。
- **精准事件过滤**：仅针对未归档、未免打扰的顶层对话，在出现真实人工交互请求（`ask_user_question` 提问、命令/文件/权限/MCP 审批、密钥输入提示）以及根轮次完成或失败时发送通知，自动静默过滤 OMO 内部的合成等待标记（`goal_blocked`、`goal_paused`、`stalled`、`interrupted_run` 及纯文本 `question`）与子智能体中间完成事件。

## 密码登录与远程访问

桌面客户端可通过原生菜单的**连接管理**在本机与已保存的远程服务器之间切换。远程地址必须是 `https://cox.example.com` 这样的 HTTPS origin，服务端必须配置 `COX_AUTH_PASSWORD`；不接受 URL 中的凭据、明文 HTTP 或忽略证书错误。远程服务端提供与其版本匹配的 Web UI，并沿用 Cox 密码登录、同源 HTTPS API 和 WSS 连接。连接配置不保存密码。每个服务器使用独立的浏览器资料；忘记服务器会清除对应的本地会话和缓存。远程页面无权管理本地后端或桌面更新。从本地模式切出时，经确认后才停止自有后端；断开或退出远程模式不会停止服务端上的 Agent 和终端。身份验证代理的第三方 SSO 跳转不会嵌入桌面窗口。

Cox 默认监听 `127.0.0.1`。不设密码时，本机浏览器自动建立会话，不再需要配对码或配对链接；不要通过反向代理、隧道或端口转发暴露无密码模式。需要登录验证时，在启动 Cox 前设置一个至少 8 个字符的密码：

```sh
COX_AUTH_PASSWORD='use-a-long-random-password' cox --no-browser
```

密码同时保护本机和外部访问，设置密码不会自动扩大监听范围。浏览器登录后最多保持 30 天。5 分钟内失败 10 次后，密码登录会暂停，直到这段时间过去。用服务管理器运行 Cox 时，请把这个变量放在只有自己能读取的环境文件里，不要写在命令行上。旧名称 `T3CODE_AUTH_PASSWORD` 仍然可用。

要监听回环以外的地址，必须同时设置密码并显式传入 `--host 0.0.0.0`、`--host ::` 或数值 IPv4/IPv6 地址；除 `localhost` 外不接受 DNS 主机名。开发 Web 地址仍限于回环。非本机浏览器访问应使用 HTTPS，通常由 TLS 反向代理转发到 Cox。CLI 的 `auth session issue/list/revoke` 是可信本地管理入口，会复用持久化的认证策略；即使当前终端未继承服务密码，也不会修改该策略。

密码登录适用于在可信内网中自用。在公网上不要只依靠它：那样密码就是挡在能执行命令、修改文件的智能体前面的唯一屏障。如果要通过公网访问，请在 Cox 前面加一层带身份验证的代理，例如 Cloudflare Access（配合 Cloudflare Tunnel），或其他类似的身份感知代理或 VPN，并保留密码作为第二道防线。代理需要使用 HTTPS、支持 WebSocket，并通过 `Host` 保留公网域名；不可信的转发头不会授权浏览器来源。

从配对鉴权升级后，已有浏览器和客户端会话（包括 MCP）会失效，需要重新登录或批准客户端。项目、线程、消息和 provider 凭据会保留。修改或移除密码也会使已有会话失效。升级前请备份 Cox 数据目录；跨此认证迁移降级时，必须恢复对应的升级前备份。

## 检查

```sh
pnpm test
pnpm typecheck
pnpm build
```

各个包的测试也可以用 `pnpm exec vp test run <test-file>` 运行。

完整的服务端测试套件（`pnpm --filter cox test`）还需要：C 编译器，用于原生启动器的测试夹具；Playwright Chromium 及其平台依赖库，用于无头浏览器测试。用 `pnpm --filter cox exec playwright-core install chromium` 安装浏览器。这些只是测试的前置条件，不是桌面客户端的组件。

## 目录结构

- `apps/web`：浏览器界面。
- `apps/server`：本地 API、智能体进程与编排。
- `apps/desktop`：macOS 与 Windows Electron 桌面客户端。
- `apps/mobile`：面向 iOS 17+ 与 Android 8+ 轻量版的 `@cox/mobile` 纯远程 Capacitor 启动器与原生隔离 WebView 客户端。
- `packages/client-runtime`：浏览器状态与本地连接运行时。
- `packages/contracts`、`packages/shared`：通信协议契约与共享工具。
- `packages/provider-*`：本地智能体适配器。
- `packages/source-control-*`：本地项目使用的 Git 托管平台集成。

内部包名仍沿用 `@t3tools/*`，以保持派生源码的兼容性；这并不表示会连接 T3 的云服务。

Cox 图标维护在 `apps/web/public/cox.svg`，界面、启动画面、浏览器标签页图标（favicon）和 Cox Mobile 应用图标都复用这个文件。修改后请运行 `node scripts/generate-icons.mjs` 重新生成 PNG、ICO，以及 iOS、Android 和启动图。`node scripts/generate-icons.mjs --check` 会在 Capacitor 占位图标被提交时失败。这个维护命令需要 Playwright 的无头 Chromium。

## 署名与许可

本项目保留上游的 MIT 许可证和第三方声明，详见 [LICENSE](LICENSE)。Cox 是派生项目，不是 T3 的官方发行版本。
