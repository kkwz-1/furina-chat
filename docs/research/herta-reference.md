# Herta 对 Furina 简约 Pi 改造的参考

查阅日期：2026-09-08。检查版本：[f54241e082b2a8cffc69f5c0e0550ade1af0ee84](https://github.com/PersonaCLI/Herta/commit/f54241e082b2a8cffc69f5c0e0550ade1af0ee84)。本次只阅读源码与依赖，没有安装或执行 Herta。

## 结论

Herta 可以参考交互与边界，但它不是 Pi 应用。其核心没有生产依赖，锁文件中没有 Pi 包；实际使用自写的 `CodingAgentRuntime` 和 `runBackendTurnLoop`，自行组织模型推理、工具注册、权限、重试、上下文和历史。[核心依赖](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/packages/core/package.json)、[锁文件](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/pnpm-lock.yaml)、[执行循环](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/packages/core/src/backend/backend-turn-loop.ts)

## 值得参考的四点

1. **权限判断与界面等待分开。** `PermissionRule` 返回允许、拒绝或询问；`OverlayAskResolver` 只显示待确认请求并等待决策。它校验 `requestId`，拒绝过期确认；取消等待使用 `AbortError`，不写成“用户拒绝”，避免污染下一轮模型上下文。Furina 可将这个小接口接到 Pi 工具审批钩子，首期只保留逐次确认，省去 Herta 的风险分类、缓存和项目规则。[权限接口](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/packages/core/src/permission-engine.ts#L81)、[审批等待](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/packages/app-server/src/overlay-ask-resolver.ts)

2. **工具详情按需展开。** `groupRecord` 把连续系统记录投影成一个 `activity` 分组，用户和角色消息直接通过；这个变换只影响呈现，不改原始记录。Furina 可采用单列对话与折叠工具组，不必先建固定三栏工作台，也不应为了 UI 再造一套模型 transcript。[界面分组](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/packages/gui/src/renderer/components/Workspace/group-record.ts#L113)

3. **目录校验使用一致的真实路径语义。** 根目录优先用 `realpathSync.native`，注释记录了 Windows junction、subst 和映射盘造成的根目录与候选文件比较不一致问题。Furina 应参考这类兼容性用例，再给 Pi 文件工具加一层小范围目录检查；只借鉴一致的 native realpath 思路，不照搬解析失败后退回 lexical 比较的权限策略，也不移植整套跨平台禁用目录清单或把工作目录误称为进程沙箱。[根目录归一化](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/packages/tools/src/validate-workspace-root.ts#L27)

4. **角色表达不决定执行权限。** Herta 把角色与编码后端分离，编码后端返回结构化报告，角色自身不拥有权限策略。Furina 可保留这个边界，但当前以 Agent 工具为主，只需默认普通 Pi 会话；以后启用角色时增加表达层即可，不必引入第二个模型来转述每次结果。[运行时边界](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/packages/core/src/backend/coding-agent-runtime.ts#L160)、[设计说明](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/README.md)

## 对 Furina 的取舍建议

采用 **Electron/React 界面 → 薄的 Pi 会话适配层 → Pi SDK**。让 Pi 承担 Agent 循环、模型协议、上下文压缩与原生会话存储；Furina 只负责窗口、任务入口、IPC、设置、审批和必要的平台工具。原 `ConversationRuntime` 收缩为生命周期与 revision 快照桥接，避免继续维护第二套规划器、执行器和持久化 transcript。

不移植 Herta 的双模型协作、叙事补全文本协议、梦境记忆、后台调度、自写 Agent 循环、复杂审批策略及多包架构。这些服务于其角色产品目标，会增加当前 Pi 工具项目的复杂度。[产品与模块目标](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/README.md)、[自写运行时](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/packages/core/src/backend/coding-agent-runtime.ts)

代码借用须保留其 MIT 声明；角色美术、音频及游戏来源文本不属于该 MIT 授权范围。[许可证](https://github.com/PersonaCLI/Herta/blob/f54241e082b2a8cffc69f5c0e0550ade1af0ee84/LICENSE)
