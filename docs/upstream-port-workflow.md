# Cox 上游移植工作流（upstream-port）

Cox 本地项目工作流 `.cox/workflows/upstream-port.mjs` 覆盖 7 个上游和 1 条批量 `references` 通道，安全约定见 `docs/upstream-porting-runbook.md` 第 10.5、14 节。先升级到支持 `Cox.agents` 的服务器，再在 **工作流库 → 项目** 审核并信任本地 v14 文件及其依赖的新指纹。不要直接覆盖已安装快照。**仅验证时输入 `{"validateOnly":true}`**：终审通过后返回 `validated`，不进入合并、推送或发布。省略该字段或传 `false` 的正常手动启动仍授权本轮在审核通过后合入推送并发布 Cox 源码/npm 包。

## Agents 与授权

从 Cox **Agents** 按岗位（`specialty`）选择：统筹负责准备、工作树、合并与发布；代码探查负责上游检查，文档调研负责参考项目；架构诊断判断范围；开发修复负责实现、返修和集成；代码审查独立复审、终审；质量验收运行联合测试。优先使用项目配置，没有时使用全局配置。缺失、同级存在多个同岗位代理、未选模型、设置了额外工作树或个人预算时，在启动代理前停止，不改用其他模型或绕过限制。

新线程使用所选岗位的模型、选项、技能、指令、权限及并发限制。需要批准的岗位不会自动提升到完全访问。纠错和常规返修沿用原线程，每次独立审核另开线程。工作流保存本轮岗位快照；同基准续跑时若 Agents 配置已改变，不复用旧权限的线程。

单次启动内，检查、独立通道与每轮定向修正最多并行 8 个执行（`WORKFLOW_CONCURRENCY = 8`）；工作流本身仍以 `concurrency: 1` 串行运行，不改变服务器全局并发、线程或队列限制。

仅接受服务器标明的 `manual` 或 `studio` 启动，其他来源或带 `trigger` 的输入在启动代理前即停止。无定时任务。`batch: "omp-dsh"` 限定移植范围，不能和 `draft` 同传。`validateOnly` 不减少检查、复审、测试或终审，也不会免除实际调用模型的费用。

## 运行与门控

1. 固定只读远端 `main` 基准并创建隔离 worktree；原检出只作记录，不修改、不清理也不 stash。
2. 检查 7 个上游与批量 `references` 通道（共 8 条），全部返回来源绑定的 `coverage`；DSH 的 npm 版本与 acp-plus 提交分别核验，兼容门控不可绕过。第 14 版每次手动运行都用 `npm view @deepseek-ai/dsh dist-tags.latest --prefer-online` 查询 `latest` 标签，DSH 检查器顶层必须包含 `npmLatest`（字符串）与 `runtimeLockVerified`（布尔），这两项只用于 schema 与定向修正；任何 DSH `sourceResults` 的 npm target 必须等于 `npmLatest`，漂移硬拒绝。`runtimeLockVerified: false` 永不采纳、仅跟踪；非 `latest`（例如更高的 `next` 或 `alpha`）不得作为更新，`latest` 本身为预发布时允许。桥接仓库独立核验为未变或向前（`ahead` 且 `behind_by: 0`），保持各自兼容门控与当前最新 npm。仅当候选等于 `latest`、锁门控通过且 node/peer/provider 均为已核实 `compatible` 时符合条件；范围判断必须明确优先选择符合条件的新 `latest`，不得随意跳过。没有定时器、调度、触发器或自动启动。DSH 兼容性仅可按定向 `dsh-runtime`/`dsh-acp-plus` 证据与新的非空证据逐键保守降级（`compatible → unverified/incompatible`、`unverified → incompatible`，永不提升）；不合规或未证实的 DSH 仅等待跟踪，不进入实现、不写 pin、不采纳 coverage 或动态能力，独立通道继续。首次引用来源以已核验完整 SHA 的 `base = target` 对照 Cox 当前行为；此后仅 HEAD 漂移不算可操作更新，当前 `adopt`（即使版本或目标未变）才是动作项。
3. 范围判断只选择有更新或存在 `adopt` 的通道；选中通道必须包含全部 coverage `adopt` ID。共享桌面改动只分配一次；若两个通道触及同一共享桌面实现路径，必须在集成前停止，各提供方专属改动留在各自通道。coverage 评审按 ID 汇总进 `docs/upstreams.json` 顶层 `capabilityReviews`，与当次 coverage 完全一致，不编造未发生的历史。
4. 各通道隔离实现后进入独立复审，最多十轮返修；联合测试构建先执行初始测试，最多十轮返修，初始复审与初始测试均为独立阶段且不计入十轮返修上限。审核或测试通过即提前结束，不消耗剩余轮次；许可证、权限、数据安全、未知类别、格式错误、身份或指纹/基线不匹配等安全类问题立即硬停，不进入返修。范围判断的定向修正仍保持每通道最多两个请求，不受上述十轮上限影响。必须通过 `node scripts/upstream-port.ts verify`、`node scripts/dsh-runtime-lock.ts --check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 及适用的包检查、replay、native、smoke 检查。DSH 被选中的新 npm 版本或变更的桥接目标在实现复审门控必须包含实际变更的 `packages/provider-dsh/src/server/runtime-lock.json`；`--update` 只在已审核候选 pin 修改后于隔离临时目录重查 `latest == DSH_VERSION`、无 overrides 重新生成并原子写入。无更新或无采纳时以 `no-updates` 结束，不改代码也不写文档、不合入、不发布。
5. 仅验证模式在终审通过后结束。正常模式禁止强推，包括 `--force-with-lease`。门禁与最终审核通过后自动合并推送：合并前核对原检出干净且位于 `main`、固定基准未漂移、集成树指纹一致；已有状态文件时完整匹配才零公开操作恢复。随后自动执行发布预检与 Cox 源码/OIDC npm 发布（不含任何桌面版）；初次发布在无状态文件时以原子独占方式初始化状态，恢复仅在完整绑定与公开证据一致时补齐安全缺失资产，禁止覆盖或重复公开操作。结果未知时停止并等待人工核对，不自动重试。

发布成功状态为 `released` 或 `already-released`，合并、发布预检与发布失败沿用原状态。取消会停止活动代理且不能恢复；在合并或发布期间取消、失败或结果未知时可能已产生部分公开操作，必须按运行证据人工核对。移植代理不设固定时间上限，“可能已停滞”仅为提醒。

第 14 版沿用第 8 版的结果语义：顶层业务结果 `outcome`（`success`、`partial`、`blocked`、`failed`、`cancelled`）及适用的具体 `reason`，对应 `status`：`validated`、`released`、`already-released`、`no-updates` 为 `success`（存在自动延后项或 DSH 不兼容仅跟踪更新时为 `partial`）；结果中的 `stopped`（未授权、门禁等阻断）、`no-port`、`merge-blocked` 为 `blocked`；`merge-failed`、`merge-unknown` 为 `failed`；合入推送后的发布预检、发布受阻、失败或未知为 `partial`。引擎级取消或停止在界面显示 Cancelled 或 Failed；运行列表与详情以业务结果和具体原因替代旧状态或误导性的“无结果”，详情读取中断时显示“Run details were interrupted.”并提供明确 Retry，加载结果显示“Loading result…”。其他工作流的任意 `status` 不重分类。

## 结构化决策与定向复核

第 14 版中，各通道检查的结构化结果（含 `coverage`）与范围判断结果是唯一权威记录；范围判断、修正与确认阶段的决策摘要由这些数据自动生成并记录，代理不手写摘要，也不维护与之竞争的 Markdown 或 `result.json` 作为判定依据。证据存在冲突时以结构化 finding 报告。

首次范围判断发现可修正项时按有界流程处理：仅证据不一致可交给原通道代理在同一会话中修正，每轮后由新的 `scope-r1/r2` 判断独立复核。每个通道总计最多两个修正请求（`correct-<通道>-r1/r2`，沿用原检查线程与确定性 ID）；普通空、无效或仅呈现层可修正的回答可在第 2 轮携带定向反馈重试，来源、计数、目标、许可证、影响、动态能力、coverage 身份或无关决策、DSH 兼容性提升或缺少新证据等不安全改写立即硬停，不重试也不绕过。许可证、权限、数据安全、未知类别、格式错误或身份不匹配一律阻断，不得降级。该范围修正仍为每通道最多两个请求，不受实现与集成十轮返修上限影响。独立、非关键且明确列入白名单的可选项（`ionic-keyboard-assist`、`anti-slop-effect-rules`、`enfect-effect-plugins`）也可修正；两轮后仍未解决的仅这些项可在集成阶段自动延后，保留证据并记录延后项，其他通道不受影响，随后必须由新的范围判断确认无其他问题。问题解决即提前结束；全程不新增中途批准或启动入口。

## 检查复用与远端漂移

同一仓库、同一固定 `main` 基准下上一轮成功通过的检查仅作为复核提示：匹配通道仍需由原检查代理实时重新核验每个来源的基准、目标、数量与比较结果，并在本轮目录提交新证据，或直接执行完整新检查；`t3` 与 `dsh` 不跨运行复用，未重新确认的结果不会沿用，候选结果也不会被自动采纳。只保存成功的检查数据，不保存权限或批准。

T3 超过 60 条提交时按拓扑顺序每组最多 60 条，超过 8 个待修问题时每组最多 8 项，每轮最多 32 组，超限停止。各组由独立开发线程顺序写同一隔离树，交接核对基准、目标、序号、问题 ID、`scripts/upstream-port-snapshot.mjs` 树指纹、证据及测试。最终由通道负责人合并台账并复测。完成分组不等于审核通过，遗留问题须由独立审核逐项给出验证结论和证据。

失败后优先从检查点续跑。先校验工作树、来源、工具链和证据，仅复用有效步骤。返修未完成时保留最后可核验的草稿，不沿用旧批准。旧检查点不可用时，输入 `draft: { source, directory, base, lanes: [{ upstream, tree, findings? }] }`，分别为原运行 ID、临时目录名、基准 SHA、各通道树 SHA 和可选的未解决问题文本列表；建议同时设置 `validateOnly: true`。导入前核对源目录及提交、排除公开操作痕迹；仅导入本轮选中的通道，所有问题重新审核。

范围判断（含通道纠错复核）、集成和终审均核对远端 `main`。只出现有效的基准前移时，最多自动更新三次，在隔离树变基并重新验证。未知基准、分叉、冲突、其他阻塞或公开操作结果不明时停止，禁止擅自重试。离线验证可运行 `node --test .cox/workflows/tests/*.test.mjs`，不调用真实模型。

## 扩展引用目录

新增引用来源或跟踪项时，在目录的规范来源和 `.cox/workflows/lib/port-capabilities.mjs` 的 `TRACKS.references` 中添加 `{ id, source, focus }`（`source` 与规范来源及 `docs/upstreams.json` 逐字一致）；引用型来源使用 `head owner/repo`、`type: "head"`、`line: "main"`、`primary: true`。引用 HEAD 由 `TRACKS.references` 推导，不再维护第二份来源列表；`references` 通道会自动批量检查，`coveragePrompt`/`coverageSchema`/`normalizeCoverage` 自动生效，无需按来源写分支。保留全部必选 ID，详见手册第 10.5 节。

## OpenChamber 工作流

以下为 OpenChamber 原有工作流及其模型配置，保留原样，与 Cox v8 的自动授权政策分开。

`.openchamber/workflows/upstream-port.js` 是可在 OpenChamber 中手动运行的独立工作流，名称为 `upstream-port`，行为保持不变。它检查 Cox 关注的全部上游，自动完成范围判断、隔离移植、独立审核返修、联合测试构建和结果审核；只有用户明确同意才合入主干并推送，发版还需再次单独批准，沿用第 14 节的审批要求。没有定时器、触发器或快捷批准参数，不会自动启动。除检查新版本是否破坏 Cox 外，它还按手册 10.2、11.2、11.6 寻找可借鉴的新上游能力并在同一轮实现已采纳项，其余记为开放项。

| 工作                                                             | 模型                |
| ---------------------------------------------------------------- | ------------------- |
| 准备、检查、worktree、写代码、测试、修复、集成、构建、合入、发布 | `us/deepseek-flash` |
| 范围判断、全部代码复审、最终结果审核、中文报告                   | `us/gpt-6.3-astra`  |

本地工作流库中的 `upstream-watch` 已退役（文件和历史保留），不提供额外运行模式；Cox v14 不创建重复监视，`.openchamber` 与上游监视脚本不在本次改动范围内。
