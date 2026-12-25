# Cox 上游移植工作流（upstream-port）

Cox 本地项目工作流 `.cox/workflows/upstream-port.mjs`（第 5 版，上一可信版本为第 4 版）覆盖 `docs/upstream-porting-runbook.md` 中的 7 个上游与 1 条批量 `references` 通道，以及第 10.5、14 节的覆盖与安全约定。更新后在 **工作流库 → 项目** 重新审核并信任第 5 版，再由用户明确手动启动一次；该次启动本身即为自动合并、推送及 Cox 源码/npm 发布的授权。

## 模型与授权

所有代理使用 OMP 实例 `omp`：执行使用 `cox/deepseek-v4.1-flash~82538bff7a`，范围判断、代码复审、最终审核与中文报告使用 `cox/gpt-6.3-astra~642f5fba95`。

工作流输入保持 `Schema.Struct({ trigger: Schema.optional(Schema.String) })`。授权只来自已信任版本的显式启动：`body(args, context)` 仅在服务端 `context.origin` 为 `manual`（CLI/MCP 启动）或 `studio`（直接调用工作流库）且 `trigger` 未提供时获授权；`origin` 缺失说明服务端过旧，须先升级服务端。其他来源或带 `trigger` 的调用会在启动任何代理前返回 `stopped`、stage `authorization`。没有提问、`asks`、`approvals` 或合成批准字段，也没有定时器、调度、触发器或第二个监视工作流。

## 运行与门控

1. 固定只读远端 `main` 基准并创建隔离 worktree；原检出只作记录，不修改、不清理也不 stash。
2. 检查 7 个上游与批量 `references` 通道（共 8 条），全部返回来源绑定的 `coverage`；DSH 的 npm 版本与 acp-plus 提交分别核验，兼容门控不可绕过。首次引用来源以已核验完整 SHA 的 `base = target` 对照 Cox 当前行为；此后仅 HEAD 漂移不算可操作更新，当前 `adopt`（即使版本或目标未变）才是动作项。
3. 范围判断只选择有更新或存在 `adopt` 的通道；选中通道必须包含全部 coverage `adopt` ID。共享桌面改动只分配一次；若两个通道触及同一共享桌面实现路径，必须在集成前停止，各提供方专属改动留在各自通道。coverage 评审按 ID 汇总进 `docs/upstreams.json` 顶层 `capabilityReviews`，与当次 coverage 完全一致，不编造未发生的历史。
4. 各通道隔离实现、独立复审与最多两轮返修，再做联合测试构建与最终审核；必须通过 `node scripts/upstream-port.ts verify`、`pnpm typecheck`、`pnpm test`、`pnpm build` 及适用的包检查、replay、native、smoke 检查。无更新或无采纳时以 `no-updates` 结束，不改代码也不写文档、不合入、不发布。
5. 门禁与最终审核通过后自动合并推送：合并前核对原检出干净且位于 `main`、固定基准未漂移、集成树指纹一致；已有状态文件时完整匹配才零公开操作恢复。随后自动执行发布预检与 Cox 源码/OIDC npm 发布（不含任何桌面版）；初次发布在无状态文件时以原子独占方式初始化状态，恢复仅在完整绑定与公开证据一致时补齐安全缺失资产，禁止覆盖或重复公开操作。结果未知时停止并等待人工核对，不自动重试。

成功状态为 `released` 或 `already-released`，合并、发布预检与发布失败沿用原状态。取消会停止活动代理且不能恢复；在合并或发布期间取消、失败或结果未知时可能已产生部分公开操作，必须按运行证据人工核对。移植代理不设固定时间上限，“可能已停滞”仅为提醒。

## 扩展引用目录

新增引用来源或跟踪项时，在目录的规范来源和 `.cox/workflows/lib/port-capabilities.mjs` 的 `TRACKS.references` 中添加 `{ id, source, focus }`（`source` 与规范来源及 `docs/upstreams.json` 逐字一致）；引用型来源使用 `head owner/repo`、`type: "head"`、`line: "main"`、`primary: true`。引用 HEAD 由 `TRACKS.references` 推导，不再维护第二份来源列表；`references` 通道会自动批量检查，`coveragePrompt`/`coverageSchema`/`normalizeCoverage` 自动生效，无需按来源写分支。保留全部必选 ID，详见手册第 10.5 节。

## OpenChamber 工作流

以下为 OpenChamber 原有工作流及其模型配置，保留原样，与 Cox v5 的自动授权政策分开。

`.openchamber/workflows/upstream-port.js` 是可在 OpenChamber 中手动运行的独立工作流，名称为 `upstream-port`，行为保持不变。它检查 Cox 关注的全部上游，自动完成范围判断、隔离移植、独立审核返修、联合测试构建和结果审核；只有用户明确同意才合入主干并推送，发版还需再次单独批准，沿用第 14 节的审批要求。没有定时器、触发器或快捷批准参数，不会自动启动。除检查新版本是否破坏 Cox 外，它还按手册 10.2、11.2、11.6 寻找可借鉴的新上游能力并在同一轮实现已采纳项，其余记为开放项。

| 工作                                                             | 模型                |
| ---------------------------------------------------------------- | ------------------- |
| 准备、检查、worktree、写代码、测试、修复、集成、构建、合入、发布 | `us/deepseek-flash` |
| 范围判断、全部代码复审、最终结果审核、中文报告                   | `us/gpt-6.3-astra`  |

本地工作流库中的 `upstream-watch` 已退役（文件和历史保留），不提供额外运行模式；Cox v5 不创建重复监视，`.openchamber` 与上游监视脚本不在本次改动范围内。
