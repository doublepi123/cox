# Cox 上游移植工作流（upstream-port）

`.openchamber/workflows/upstream-port.js` 是可在 OpenChamber 中手动运行的独立工作流，名称为 `upstream-port`。它检查 Cox 关注的全部上游，自动完成范围判断、隔离移植、独立审核返修、联合测试构建和结果审核；只有用户明确同意才合入主干并推送，发版还需再次单独批准。没有定时器、触发器或快捷批准参数，不会自动启动。除检查新版本是否破坏 Cox 外，它还按手册 10.2、11.2、11.6 寻找可借鉴的新上游能力并在同一轮实现已采纳项，其余记为开放项。

## 覆盖的上游与模型

固定白名单为 `t3`、`omo`、`omp`、`pi`、`opencode`、`cliproxyapi`、`dsh`，沿用 `docs/upstream-porting-runbook.md` 的 T3 逐条台账、OMO 11.1、OMP 11.2、Pi 11.3、OpenCode 11.4、CLIProxyAPI 11.5、DSH 11.6、手抄数据第 12 节与工作流安全约定第 14 节检查要点。DSH 同时跟踪两个相互独立的来源：npm `@deepseek-ai/dsh` 是版本来源（当前发布通道为预发布版，严格 SemVer 计入预发布并禁止把更旧版本当作更新），`AndPuQing/dsh-acp-plus` 的真实默认分支 HEAD 是提交来源（固定 SHA 与 tarball 校验，提交不能按版本号比较）；任一来源单独变化都能被发现，且目标值由检查结果绑定后传给实现与审核，不能自行改写。默认分支 SHA 不同不等于向前更新：检查/状态只用只读 GitHub compare 验证 base/target 及 ahead/behind/diverged/identical/unavailable，只有已验证超前且 behind 为 0（或未变的已验证 identical）才可能是升级候选；回退、分叉、计数/端点不符或查不到一律等待且不可作为升级目标。HEAD 本身取不到或不是有效完整 SHA 仍按源不可用硬停；已取得有效 HEAD 但仅 GitHub compare/提交核验暂时不可用时，只有 DSH 进入等待/仅跟踪，不能误停其他上游。`watch` 的 DSH 结果必须用 `sourceResults` 分源记录 npm 版本与 acp-plus 提交及各自计数、结构性 comparison 与 compatibility，报告和选择提示不把两类计数混加（`port` 的 DSH `newCount` 置空，`hasUpdate` 按分源计算）；不满足条件时脚本强制不给出跟进建议。`port` 的 DSH 结构化检查包含 compatibility（node/peer/provider）与 comparison；未证实/不兼容、wait/skip、回退/分叉/不可查的 DSH 硬性禁止进入写代码阶段，只保留跟踪与原因，且不阻挡其他已选上游，也不会误报“无更新”。

| 工作                                                             | 模型                |
| ---------------------------------------------------------------- | ------------------- |
| 准备、检查、worktree、写代码、测试、修复、集成、构建、合入、发布 | `us/deepseek-flash` |
| 范围判断、全部代码复审、最终结果审核、中文报告                   | `us/gpt-6.3-astra`  |

## 自动流程

1. **准备与磁盘隔离**：准备代理在用户磁盘 `~/.cache/cox-work/` 下用 `mktemp -d "$HOME/.cache/cox-work/port-<runid>-XXXXXX"` 创建重型临时根（不使用 `/tmp/opencode`），`realpath` 返回绝对路径；脚本严格校验路径位于 `~/.cache/cox-work`、匹配本次 run id、无 `..`/空白/命令元字符，提示代理对路径加引号且不 eval 不可信文本。重放时复用同一 run id 对应的唯一固定根。固定 `main` 提交作为 Cox 基准；原检出必须完全干净（包括新增工作流与工具文件），有未提交/未跟踪内容会在准备阶段停止。不修改原检出、既有分支、不 stash、不清理。
2. **结构化检查全部上游**：只读核对每个上游完整且唯一的来源集合和各自基准。版本来源按仓库版本语义比较（忽略 `v` 前缀和构建元数据，保留原始标签取证，例如 `19.8.1` 与 `v19.8.1` 视为同版本）；提交来源（T3 完整 SHA、DSH 的 acp-plus 默认分支 HEAD）严格要求完整 40 位 SHA，不按版本号比较；DSH 的 npm 来源按来源规则计入预发布，不得只筛稳定版，目标版本低于基准按降级拒绝。DSH 还要成对检查 npm 目标版本与候选 acp-plus 提交：读取目标包 `engines.node` 与 Cox 当前 Node/`package.json` 比较，读取候选提交的 `peerDependencies` 确认二者互相接受；Node 不兼容或 peer 不匹配时建议等待，不能自动抬高 Cox Node 或绕过 peer，只跟踪不升级现有运行版本；实际已检查和未验证项必须分开说明。OMP 与 DSH 的检查结果还必须带结构化 `capabilities` 列表（每项含 `id`、`kind`：`rpc`/`state`/`setting`/`flag`/`data`/`acp`、`sinceVersion`、`decision`：`adopt`/`defer`/`not-applicable`、`reason`），按手册适配清单审查新能力：OMP 对照 RPC 命令/帧与 `RpcSessionState` 字段、设置键与默认值、CLI 参数、模型角色与 `pi-catalog` `roleDefaults`；DSH 对照 ACP agent 能力、斜杠命令、配置 schema、模型/角色数据。OMP 角色链/`roleDefaults` 变化必须以 `kind=data`、`id=role-chains` 标出并强制 `adopt`，刷新 `omp-role-chains` 数据记录（`packages/shared/src/ompRoles.ts`、`docs/upstreams.json` 指纹与匹配器测试）。DSH 能力只有在 npm 版本与 acp-plus 提交配对、Node 引擎、peer 要求及 `provider-dsh` 兼容全部确认且提交比较为已验证向前时才能 `adopt`，否则一律降为 `defer` 仅记开放项，只跟踪不实现。缺来源、重复、`unavailable`（即使退出 0）、计数漂移、降级或任何失败都安全停止；由结构化来源结果计算更新状态，OpenCode v1/v2 与 DSH 版本/提交独立来源分别判断。
3. **GPT 决定范围**：只能从本轮有更新的白名单上游中选择子集；未选中的更新上游须说明原因。范围判断可只在已选上游的 `adoptions` 中选择其检查结果中 `decision=adopt` 的能力；未知、非 `adopt`、未选上游或在跳过条目的采纳一律拒绝，OMP 角色链强制采纳必须选中，未选中的 `adopt` 能力转为 `defer` 开放项。DSH 只有后续确认配对、Node 与 `provider-dsh` 兼容后才可升级或采纳能力，否则只更新跟踪记录与开放项，不能修改固定版本、桥接提交、provider、依赖或 Cox Node，也不能记虚假 `reviewedThrough`。无更新直接结束，**不询问**合入或发布。
4. **共享 tree 快照指纹**：`scripts/upstream-port-snapshot.mjs` 用临时 index 从固定 base 构建候选 Git tree，覆盖暂存、未暂存、未跟踪、文件模式和符号链接，任何 Git/工具失败立即停止；提供 snapshot、verify-worktree、verify-commit、verify-version-commit。版本提交校验要求仅两个版本文件变化、除顶层 `version` 外 JSON 深度相等、文件保持普通 `100644` 模式且只有一个父提交。
5. **隔离 worktree**：为集成和选中上游建立基于固定基准的 detached worktree，不创建命名分支、不触碰既有 worktree，不自动删除或清理。
6. **并行改代码**：各选中上游在自己的 worktree 实现并更新 T3 台账、版本/数据记录、开放项、审计 README、CI 矩阵和许可声明。已采纳能力必须在同一轮实现并带测试；最低支持版本尚无该能力时按版本门控（如 OMP `OMP_VERSION_GATED_SETTINGS` 与兼容性辅助函数）。每个延期能力必须逐项写入 `docs/upstreams.json` 开放项；OMP 角色链变化强制刷新 `omp-role-chains` 数据文件、指纹、`upstreamRef` 与匹配器测试，不得延期。T3 上游提交只放在检查阶段的完整 scratch clone，各阶段使用 `GIT_ALTERNATE_OBJECT_DIRECTORIES`；合入批准后 fetch 进 Cox 对象库（不加 remote）并以普通环境复核。审批前不提交推送。预期红测放 `redTests`，最终绿测/检查放 `tests` 且退出 0。
7. **独立 GPT 审核与返修**：审核直接看实际 diff/未跟踪文件/记录/日志并用 helper 重算指纹。身份/工作树/HEAD/指纹/证据/字段类型等硬校验任一失败安全停止；审核拒绝必须带阻塞项或必修项，可修拒绝的阻塞项、必修项与 problems 全部反馈给原作者返修（首轮 `forkFrom` 原作者，之后 `forkFrom` 最近一次成功返修，始终同一 worktree，并传入上一轮指纹与修复摘要；最多 2 轮返修，仍阻塞则停止）；approve 只能在没有阻塞项/需修项时给出，必须有至少一条非空 `checksVerified`（空列表或空白字符串拒绝），`problems` 只能包含明确以 `Nonblocking:` 开头的非阻塞建议，未知错误/未标注问题/矛盾信息/指纹不符安全停止。阶段审核只要求本阶段专项证据（真实逐条 T3 台账、红绿专项测试、触及文件 lint/typecheck、记录检查等），不要求集成阶段构建或批准前 `release:pack`；T3 必须逐提交真实台账，禁止用未完成大批量延期冒充完成。审核还要核对采纳能力已实现且有测试与版本门控、延期能力已逐项记为开放项、角色链数据记录/指纹/匹配器测试同步；DSH 未确认兼容时的任何能力适配只能记为开放项并拒绝进入实现。
8. **集成与联合测试构建**：按审核通过的 tree 指纹校验后把各 lane 完整内容装入集成 worktree（不提交）；对同一最终树运行固定必跑门禁 `node scripts/upstream-port.ts verify`、`pnpm typecheck`、`pnpm test`、`pnpm build` 及适用包/格式/replay/native/smoke 检查并记录真实退出码。`baselineFailures` 仅允许匹配带基准证据的 lint/格式命令，不能豁免固定门禁；缺失门禁或非零即失败。集成失败最多返修 2 轮（第二轮起 fork 上一轮返修），更新指纹重测；耗尽或指纹不一致停止。
9. **最终 GPT 结果审核**：只读核对最终树指纹、台账/记录、许可边界、门禁和未验证项，写详细中文报告和简短审批摘要；拒绝或空结果不询问合入。
10. **合入主干并推送**：仅人工运行且明确选择 **“合入主干并推送”** 时执行；批准但备注非空视为未确认，必须清空备注重新确认。提示为简短中文，只说明将变更什么、影响、基线短提交和选择后果；完整哈希、命令和日志在运行报告/证据里。合入代理先查 `evidence/merge-state.json` 恢复：完整已推送且本地/远端/树一致返回 `alreadyDone` 不重复操作，部分状态阻塞。未开始时核验原检出干净、本地/远端 main 在基准、集成树指纹和证据一致；先建提交，推送前重查远端仍为基准，用 `git push origin <verifiedCommit>:refs/heads/main` 显式推送已验证的 detached 提交（不推旧本地分支引用），禁止 `--force` 和 `--force-with-lease`；远端更新成功后才快进本地 main。异常或空返回报告“结果未知，须核对远端和状态文件，禁止自动重试”。
11. **只读发布预检**：合入成功后只读确定拟发布 Cox 源码/npm 版本、标签 `v<version>`、已合入完整提交及远端状态，绑定基准和 tree 指纹；不授权或选择桌面独立版本。预检失败使用专用报告，明确“已经合入主干并推送（短提交）、发布预检失败原因、尚未请求或执行发布”。
12. **单独批准发布**：再次简短中文询问，展示拟发布版本、短提交、变更、影响和选择后果；仅明确选择 **“批准本次发布”** 且无备注才执行。发布代理明确区分初次发布与恢复：
    - **初次发布（无状态文件）**：状态文件缺失本身不算失败。必须先只读确认仓库/原检出干净，本地 main、远端 origin/main 均等于批准的合入提交；目标本地和远端标签、GitHub Release、npm 精确版本均不存在且无其他公开痕迹。任何查询失败/不确定，或已有公开痕迹但缺失状态文件，都阻塞（不得推断已发布或继续）。全部检查通过后，在任何副作用前用原子 no-clobber 方式独占创建并初始化 `evidence/release-state.json`（绑定版本、标签、合入提交、基准、tree、remoteBefore 和初始阶段），随后才继续并在每步后更新。
    - **恢复（已有状态文件）**：必须核对状态中版本、标签、合入提交、基准、tree、versionCommit、remoteBefore 与批准值完全一致，验证实际标签提交并执行 `verify-version-commit` 证明父子关系；全部绑定和资产/校验和/npm 精确版本/Release 完整才返回 `alreadyReleased` 且零公开操作，只补缺失安全资产、不覆盖；不一致/无法证明归属或会重复公开操作则阻塞。

    其余仍按绑定版本/提交与 `RELEASING.md` 顺序操作：必要时只改根和 `apps/server/package.json` 顶层版本（其余 JSON 不变、普通 100644、单父提交）并核对父节点/差异；先跑冻结安装、类型检查、测试、构建、冒烟，再打包并解压校验 `SHA256SUMS`、冻结安装和隔离启动冒烟，全部成功后才推送。记录发布前远端 `remoteBefore`（等于批准的合入提交）与发布后 `remoteAfter`（等于经过校验的版本提交；无需升版时两者相同）。不得重复公开操作、强推、`force-with-lease`、读取或要求私密凭证、token 模式或付费回合。发布失败/空返回报告结果未知并停止。

    恢复时还必须逐步记录每个公开操作前后的状态，并核对：GitHub Release 非草稿且非预发布、正确 tag 提交（tag 指向 versionCommit 且 `verify-version-commit` 通过）、实际下载的 `cox-v<version>.tar.gz` 与 `SHA256SUMS` 校验、npm 精确版本和远端 main。已有发布必须证据完整且零公开操作才返回 `alreadyReleased`，否则阻止，或仅在绑定状态一致时补安全缺失资产、禁止覆盖或重复公开操作。

## 验证

```sh
node --test scripts/upstream-port-workflow.test.mjs
```

离线 stub 执行真实工作流脚本，包含真实临时 Git 仓库测试快照 helper（暂存/未跟踪/模式/符号链接/失败/版本提交夹带字段、模式变化、双父提交拒绝），以及仅本地 bare origin 的离线合入/发布前后语义演练（不访问网络、不是 Cox 仓库）：验证 detached 提交显式推送后远端更新、本地再快进，升版/不升版 `remoteBefore`/`remoteAfter` 与标签提交父子关系。还覆盖仅选部分、无更新、源语义同版本 `v` 前缀、T3 与 DSH 完整 SHA、DSH 版本与提交独立变化及严格 SemVer（rc.10/rc.2、rc.a10/rc.a2、数字/字母、前导零拒绝）/降级拒绝、npm 预发布与默认分支提交源查询及失败保护、GitHub compare 验证 base/target 与 ahead/behind/diverged/不可查均等待、DSH 未证实/不兼容/wait/skip/回退/分叉/不可查硬性禁止写代码且不阻挡其他上游、OMP/DSH 结构化能力清单（id/kind/sinceVersion/decision/reason）与非法/重复拒绝、范围只能为已选上游选择 adopt 能力且拒绝未知/非 adopt/跳过上游、OMP 角色链变化强制 adopt 并刷新 `omp-role-chains` 数据与匹配器测试、实现/审核提示要求采纳项带测试与版本门控且延期项写入 `docs/upstreams.json` 开放项、DSH 未确认兼容时能力一律降为 defer 仅开放项、watch 单列适配机会且不混入兼容性/版本计数、watch DSH 分源结构化校验与不混加计数且不误建议跟进、审核拒绝带 requiredFixes/problems 返修全量反馈、approve 仅允许 Nonblocking: 备注、硬错误/矛盾/指纹不符停止、脚本长度 <96000 UTF-16 单元回归、来源缺失/重复/不可用/漂移、DSH 白名单与别名边界、脏检出、准备阶段拒绝不安全临时根、各类失败/空结果、审核返修链、集成返修链与耗尽、固定门禁及基线豁免边界、短中文提示、备注批准拦截、预检专用报告、发布严格绑定/已发布状态校验、合入失败与结果未知、缓存重放已完成代理和问答不重复公开操作、跨恢复重放、非人工触发、模型分配/顺序/并发与 ask 长度。

## 边界与残余风险

脚本本身不导入模块、不读写文件、不联网、不使用定时器，实际命令通过代理执行；脚本强制校验 schema、白名单、结构化来源集合、版本语义、模型、并发/总数、ask 长度与精确选项/空备注、阶段门控、tree 指纹、恢复状态及发布前后远端绑定。运行标识和固定根在 `step`/准备代理中生成，其余 ID 确定性命名以配合重放。

残余风险：文件系统隔离、不改原检出、不 stash、审批前不提交推送、T3 对象环境、测试真实性和不接触凭证仍主要靠代理提示与证据 schema，再由独立 GPT 直接检查；脚本与 helper 不是系统沙箱，代理若无视提示或伪造证据只能靠后续审核与人工审批发现。推前重查远端降低竞态，但未使用条件更新或 `force-with-lease`，仍有极小远端竞态窗口。发布部分恢复依赖发布代理按状态文件与公开状态核对，仍需人工检查证据。固定来源集合需与 `docs/upstreams.json` 同步更新；DSH 的 npm 版本与 acp-plus 提交/peer 配对及目标包 `engines.node` 来自外部包元数据，脚本只能校验版本/提交语义、降级拒绝、来源完整与目标绑定，Node 与 peer 兼容判断和“只跟踪不升级”仍由检查、范围与独立审核按规则核对；后续升级需人工确认。原检出不干净会安全停止，工作流不自动 stash/清理；临时 worktree 和证据需人工确认后清理。审批前台账 `cox_changes` 可用 `-`、数据条目 `lastCoxChange` 可暂记固定基准并在审计说明注明，提交后人工按手册补齐。
