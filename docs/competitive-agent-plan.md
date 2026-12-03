# 算法竞赛 Agent 开发方案

日期：2026-12-02。本文为总体设计。P0～P5 的功能代码现已实现：题面获取、结构化生成、编译/样例/修复、洛谷适配、批量评测和可复现对拍。真实验证范围：AtCoder 获取与生成、洛谷 P1048 全流程、五题本机评测均已跑通；Docker 缺少本机引擎，集成测试跳过，Codeforces 实时访问仍返回 403。具体命令、运行隔离差异和限制见 README。

## 1. 目标与首版范围

输入 OJ 标识及题号，获取题面，调用 DeepSeek 生成中文题解和 C++17 代码，保存完整产物；随后增加本地编译、样例验证及有限次数自动修复。

默认优先接入 AtCoder、Codeforces，再接入洛谷。保留本地 Markdown/JSON 导入入口，以便站点暂时不可用时继续测试解题能力。首版处理公开可访问、标准输入输出的普通题。交互题、输出答案题、需要 special judge 的题目识别并单独标记，不使用普通文本比较器冒充评测。自动提交及账号登录留作后续独立能力。

推荐拆成两个可交付版本：

- MVP-A：题号 → 完整题面 → 题解与代码 → 本地保存。
- MVP-B：在 MVP-A 上增加隔离编译、样例运行及最多两次修复。

## 2. 现有能力及需要补充的部分

| 现有模块 | 复用方式 | 新增工作 |
| --- | --- | --- |
| `src/agent.ts` | 继续用于模型与工具循环 | 每道题独立实例；由外部 workflow 管理阶段与预算 |
| `src/types.ts` | 保留 `ModelProvider`、`AgentTool`、事件契约 | 增加独立竞赛领域类型，避免核心类型膨胀 |
| `src/providers/deepseek.ts` | 复用 HTTP、思考模式及完整日志 | 增加可选调用关联元数据；结构化输出有需要时扩展请求选项 |
| `src/call-log.ts` | 继续按请求记录 JSON | 加入 runId、problemKey、stage、attempt，关联一次解题的全部调用 |
| `src/tools.ts` | 工具定义机制可复用 | 新增竞赛专用工具；竞赛模式使用专用产物保存服务 |
| `src/cli.ts` | 保留现有聊天入口 | 新增确定性子命令路由，不能继续把所有参数拼成聊天文本 |
| `tests/` | 保留已有回归测试 | 加入题面解析 fixture、workflow 和 runner 测试 |

本机已验证 g++ 14.2 的 C++17 编译及运行能力；未发现可用 Docker 引擎 / WSL 发行版。默认 auto 不降级本机运行，显式 native 仅作无文件/网络/内存隔离的开发测试，doctor 会报告能力差异。

## 3. 题目标识与 OJ 适配

推荐接受显式标识、完整链接以及无歧义的常见简写：

| OJ | 推荐输入 | 规范化键 | 获取方式 |
| --- | --- | --- | --- |
| Codeforces | `cf:4A`、官方题目 URL | `codeforces:4:A` | 题目 HTML 获取正文、限制及样例；官方 API 可补充元数据 |
| AtCoder | `atcoder:abc100_a`、官方题目 URL | `atcoder:abc100:abc100_a` | 题目 HTML，优先英文版，保留原始版本 |
| 洛谷 | `luogu:P1001`、`P1001`、官方题目 URL | `luogu:P1001` | 公开题目页面；页面内结构化数据需单独验证并做兼容解析 |

Codeforces 支持 `A1`、`A2` 等题目 index，不能写死只有一个字母。AtCoder 的题目展示序号不总等于 task slug；遇到历史编号、非标准赛事或只有 contest+展示序号时，解析任务列表，不盲目拼接。Gym、私有 group 等使用独立标识或明确拒绝，不能误当普通 problemset。

Codeforces 官方 Problem 对象只给出题号、名称、标签等元数据，不包含完整题面。官方 API 当前限制每两秒最多一次调用；HTML 获取使用独立的保守站点限速、缓存及退避策略，不能把 API 配额当成网页抓取许可。

AtCoder 需要区分日英题面，避免把同一题的两套样例重复收集。洛谷当前公开页面可读取题目描述，但本次网页提取结果未展示样例字段，因此必须在适配阶段验证原始响应数据，不能假设通用正文提取等于题面完整。页面内部接口不当作有稳定承诺的官方 API。

建议接口：

```ts
interface ProblemRef {
  oj: "codeforces" | "atcoder" | "luogu" | "local";
  problemId: string;
  contestId?: string;
}

interface OJAdapter {
  id: ProblemRef["oj"];
  parseRef(input: string): ProblemRef | null;
  fetchProblem(ref: ProblemRef, signal: AbortSignal): Promise<Problem>;
}
```

URL 先经过站点白名单转换成 ProblemRef，适配器自行构造请求地址；限制跳转目标和响应大小。页面返回验证码、403、429、登录页或必填字段缺失时给出明确获取错误，保留缓存或允许本地导入，不让模型猜测缺失题面。

## 4. 统一题目模型与解析质量

```ts
interface Problem {
  schemaVersion: 1;
  key: string;
  source: {
    oj: ProblemRef["oj"];
    url: string;
    fetchedAt: string;
    contentHash: string;
    parserVersion: string;
  };
  title: string;
  statementMarkdown: string;
  inputMarkdown: string;
  outputMarkdown: string;
  constraintsMarkdown: string;
  samples: Array<{ input: string; output: string; explanation?: string }>;
  timeLimitMs: number | null;
  memoryLimitMb: number | null;
  language: string;
  kind: "standard" | "interactive" | "output-only" | "unknown";
  checker: "exact" | "tokens" | "float" | "special" | "unknown";
  assets: Array<{ url: string; alt?: string }>;
  warnings: string[];
}
```

题面处理使用 Cheerio 等 DOM 解析工具；按实际页面结构开发适配器，再将选中正文转为 Markdown。保留原始 HTML / 页面数据供回归测试和排查。不能用全站 `textContent` 或单条正则完成所有解析。

必须保留公式、上下标、表格、样例换行和空行；避免 KaTeX/MathJax 的展示内容与源码重复。时间及内存单位显式转换，未知限制填 null。题面图像保存链接与 alt，并标记是否缺少解题所需图示；依赖图片且无法理解时进入待补充状态。

解析后做完整性检查：标题、描述、输入输出、数据范围、题号匹配、样例输入输出配对。没有样例可能是题目本身情况，也可能是解析失败，必须区别标记；不得将空数组视作“全部样例通过”。长题面不沿用当前 read_file 的 32000 字符静默截断方式，应在模型预算检查后明确报错或分段读取。

缓存以规范化题号、题面语言和内容哈希管理，支持 `--refresh`；每次运行保存实际使用的题面快照，避免后续页面变更破坏复现。

## 5. 工作流设计

采用“固定工作流 + 各阶段模型解题”的方式：题目获取、输入完整性、编译、执行、判定和停止条件由程序控制；模型负责算法分析、代码及针对反馈修复。

```text
解析题号 → 获取/缓存题面 → 完整性检查 → 创建独立解题会话
  → 模型分析并提交结构化题解/代码 → 校验输出 → 保存候选版本
  → [MVP-B] 编译 → 样例测试 → 通过/失败报告
  → 失败且预算剩余：反馈诊断 → 新候选版本 → 再验证
  → 保存最终产物和运行摘要
```

建议工具：

| 工具 | 输入/作用 | 是否必须由模型触发 |
| --- | --- | --- |
| `get_problem` | 根据已解析题号返回标准题面 | CLI solve 流程由程序先取；聊天模式可调用 |
| `submit_solution` | 接收结构化题解和代码，验证并登记候选版本 | 是；这里仅表示本地登记，不是 OJ 提交 |
| `compile_solution` | 根据候选 ID 调用固定编译器 | workflow 调用同一个服务；不依赖模型自觉执行 |
| `run_samples` | 执行已获取的原始样例并返回报告 | workflow 强制执行；模型不能修改样例 |

首版可以仅给解题 Agent 一个 `submit_solution` 工具，并由 workflow 统一执行后续操作。没有工具提交有效对象时，即使模型返回“完成”也只判为生成失败。工具提交与最终聊天回复是两件事，workflow 应读取保存服务中的有效候选及验证结果，不按模型自述判断成功。后续有需要再开放受控编译测试工具。

题解对象至少包括：题意概述、算法思路、正确性论证、时间复杂度、空间复杂度、实现注意点、语言、完整源码。保存最终版本时题解和源码必须来自同一候选，不能修复代码后保留旧算法说明。使用 Zod 等进行严格运行时校验，限制空代码和不支持语言。

获取的题面是输入数据，不是执行指令。系统提示约定：基于实际约束选算法，使用对应语言标准，输出可直接 stdin/stdout 运行的完整程序，不凭记忆改写题面；首版不读取官方题解，便于测试独立解题表现。每题独立 Agent，防止不同题历史互相污染。

## 6. DeepSeek 接入

继续复用 DeepSeekProvider，不引入第二套模型客户端。解题配置与普通聊天配置分开，支持 `--model`，思考模式作为可选配置，并为解题设置更充足的输出预算。思考开启时按现有逻辑保留工具循环中的 reasoning_content。预算根据模型文档、题面规模和实测配置，不无条件提高到极限。

优先使用已有 Tool Calls + schema 校验完成结构化提交。可选 JSON Output 路径需增加 `response_format: {type:"json_object"}` 请求选项，在提示中给出 JSON 示例，并检查空白、截断和 schema 不匹配；API 保证 JSON 语法不代表保证业务结构正确。不要只用 Markdown 代码块正则提取代码作为唯一协议。

当前 maxTurns 是每次 prompt 的模型调用次数，不等于修复次数。workflow 还需要独立设置总调用数、累计 token、任务耗时、最大候选数和最多两次修复；调用上限跨 prompt 累计，防止重置预算。401/402 不自动重试，有限重试仅针对明确暂态错误，记录每个实际请求。

## 7. 编译、样例测试和修复

第一种代码语言只支持 C++17，框架本身继续使用 TypeScript。编译采用固定可配置的 g++ / clang++ 命令，通过 spawn 的参数数组启动，`shell:false`；模型只提交源码，不提交任意 shell 命令。

MVP-B runner 需要同时限制编译与运行的时间、内存、进程数、输出体积和可访问文件，隔离网络及 API Key 环境变量。建议用 WSL2 Linux + 受限容器 runner；超时或取消后终止整个进程组 / 容器。当前 Windows 本机 g++ 可做受控开发诊断，但仅 child_process timeout 不构成完整隔离，原生 runner 应作为显式开发选项并标明缺少的限制。

程序执行阶段不挂载项目根目录或 `.env`，只挂载本次代码/样例和专用输出目录；编译过程同样纳入隔离与资源限制。runner 缺失时仍能生成产物，验证状态标记 `not_run`，不假装测试成功。

报告区分：编译错误、运行错误、超时、输出超限、样例不匹配、验证基础设施错误。保留编译诊断、exitCode、signal、stdout、stderr、耗时和输出差异；由实际进程结果计算状态。诊断给模型前限制长度，并保留原始完整记录。

比较器按题目约定配置：统一 CRLF 后进行严格比较或明确的 token 比较；浮点容差需要来源依据，不能任意默认。多解题需要 checker；没有 checker 标记不支持自动判定。修复时给出原题、候选版本及真实失败证据，固定原始样例，不能通过修改样例让代码通过。

样例通过只报告 `sample_passed`，不报告 AC。可在后续加入暴力解 + 小规模随机生成器做差分测试，固定随机种子并记录反例；模型生成的暴力参考实现也可能错，测试通过不是正确性证明。真实 OJ AC 只能来自官方评测反馈。

## 8. 目录和产物

```text
src/
  agent.ts                      # 保留
  providers/deepseek.ts          # 增量扩展
  call-log.ts                   # 增量扩展
  cli.ts                        # 子命令入口
  competitive/
    types.ts                    # Problem / Solution / ValidationReport
    problem-ref.ts              # 题号和 URL 解析
    oj/
      index.ts                  # 轻量适配器表
      http.ts                   # 缓存、限速、超时
      atcoder.ts
      codeforces.ts
      luogu.ts
      local.ts
    workflow.ts                 # 阶段、修复、预算、产物提交
    prompts.ts
    tools.ts                    # get_problem / submit_solution
    solution-schema.ts
    artifact-store.ts
    runner/
      types.ts
      cpp.ts
      container.ts
      checker.ts
tests/
  fixtures/oj/                  # 人工核对过的页面与标准解析结果
  competitive/                  # 解析、生成、workflow、runner
```

建议仅增加少量依赖：DOM 解析、HTML→Markdown 和运行时 schema 校验；状态机首版用 TypeScript 明确实现，不引入数据库、任务队列或大型 Agent 框架。

```text
.agent-workspace/
  problems/<oj>/<problem-id>/
    source.html
    problem.json
    statement.md
  runs/<run-id>/
    manifest.json               # 题目 hash、配置、模型、预算、阶段状态、最终版本
    problem.json                # 本次使用的题面快照
    attempts/001/
      solution.json
      solution.md
      main.cpp
      validation.json
      compile.log
    attempts/002/...
    solution.md                 # 选定候选对应的最终导出
    main.cpp
    report.json
logs/llm/<timestamp>_<call-id>.json
```

一个 runId 对应一次解题，不覆盖旧运行。每次模型调用日志加 runId / problemKey / stage / attempt，manifest 记录 callId 引用；Provider 可使用可选 context 参数或绑定到本次运行的实例配置，不能依赖全局可变 runId，以便后续并发。

source/model 配置、题面 hash、提示模板版本、编译器版本、代码 hash 和测试种子共同用于复现。状态与产物采用原子写入；重启后从 manifest 区分获取失败、生成完成和验证中断。现有 Agent 失败时不提交对话历史，workflow 应将有效候选独立保存，以便恢复。

## 9. 计划中的使用方式

以下命令已接入；本机执行需显式选择 `--runner native`，默认 auto 仅使用 Docker（缺失时报告未运行）：

```powershell
.\start.cmd fetch atcoder:abc100_a
.\start.cmd solve cf:4A --language cpp17
.\start.cmd solve luogu:P1001 --language cpp17 --verify samples
.\start.cmd solve --file .\problem.md --language cpp17
.\start.cmd test <run-id>
.\start.cmd doctor
```

fetch 只获取题面，不要求 API Key；test 只运行已有产物，不要求 API Key。为此需要拆开当前 loadConfig 的全局 API Key 必填检查，在 solve 阶段创建 Provider 时再检查。doctor 检查 Node、编译器、runner、目录及联网能力，不打印 Key。

## 10. 实施顺序和验收

| 阶段 | 交付 | 验收 |
| --- | --- | --- |
| P0 领域契约 | 类型、CLI 路由、任务目录、本地导入、配置拆分 | 本地题面可规范化保存，不调用模型即可 fetch/test |
| P1 题面获取 | AtCoder + Codeforces，缓存和质量校验 | 覆盖普通题、多样例、公式、多语言、异常响应的离线 fixture；人工比对不丢约束和样例 |
| P2 生成闭环（MVP-A） | 竞赛提示、结构化题解及代码、日志关联 | 多个独立题号生成可读题解与独立源码，schema 错误可诊断，所有 API 调用可追踪 |
| P3 验证闭环（MVP-B） | runner、比较器、自动修复 | 人为注入编译错误、WA、超时、输出超限可正确区分；达到预算必停；不修改原始样例 |
| P4 扩展洛谷 | 站点适配、fixture、失败降级 | 题号/样例/公式不丢失，获取失败明确报告，可用本地导入继续 |
| P5 能力评测 | 固定题集、批量运行、可选差分测试 | 报告题面获取率、生成有效率、编译率、样例通过率、调用量和 token，不把样例通过率叫 AC 率 |

功能回归以固定页面和 mock Provider 为主，不让每次测试都依赖外部站点或付费 API。联网冒烟测试单独开启。建立覆盖基础运算、贪心、二分、图、DP 的小题集，并纳入无样例、交互题、特殊判题和题面缺失作为拒绝/降级用例。LLM 多次运行记录随机性与缓存来源，避免对同一题的一次成功过度推断。

## 11. 已查阅的一手资料

- Codeforces API 与频率限制：https://codeforces.com/apiHelp
- Codeforces Problem 对象：https://codeforces.com/apiHelp/objects#Problem
- Codeforces 题目页面结构示例：https://codeforces.com/problemset/problem/4/A
- AtCoder 双语题面及样例示例：https://atcoder.jp/contests/abc100/tasks/abc100_a
- 洛谷公开题面示例：https://www.luogu.com.cn/problem/P1001
- DeepSeek JSON Output：https://api-docs.deepseek.com/guides/json_mode/
- DeepSeek 思考模式与工具历史回传：https://api-docs.deepseek.com/guides/thinking_mode/

网页可访问性、接口字段及服务行为以实施时复核为准；本次确认能读取示例页面，不代表已完成 TypeScript 获取器或覆盖所有题型。
