# Algo-Agent

一个用于算法竞赛 Agent 功能测试的 TypeScript Demo。通过命令行或自然语言，串联 **获取题面 → 生成中文题解与 C++17 代码 → 本地编译测试 → 有限修复 → 个人账号提交 → 查询评测结果**，并保存模型调用日志和运行产物，便于检查每一步实际发生了什么。

项目借鉴 Pi Agent 的有状态对话、工具调用循环和事件订阅思路，独立实现 Agent 核心，不依赖 Pi SDK。模型通过 DeepSeek HTTP 接口调用，OJ 适配、本地执行和远程提交分别实现，可独立测试和替换。

这是面向开发与实验的 Demo。**本地样例通过、对拍通过和 OJ 最终 AC 是三种不同的结果**，程序会分别记录，不用模型的口头回答代替真实验证。

## 目录

- [功能与支持范围](#功能与支持范围)
- [快速开始](#快速开始)
- [交互式使用](#交互式使用)
- [命令行使用](#命令行使用)
- [个人账号与远程提交](#个人账号与远程提交)
- [配置说明](#配置说明)
- [本地执行与结果判定](#本地执行与结果判定)
- [日志与产物](#日志与产物)
- [架构与扩展](#架构与扩展)
- [开发验证](#开发验证)
- [常见问题](#常见问题)
- [当前限制](#当前限制)

## 功能与支持范围

| 功能 | 当前行为 |
| --- | --- |
| 交互式 Agent | 多轮对话、工具调用、事件订阅、任务取消、最大调用轮数 |
| 题面获取 | 洛谷、AtCoder、Codeforces 的题号和官方链接；缓存题面、约束、样例和来源 |
| 本地题面导入 | 标准 JSON 或约定格式的 Markdown，便于离线测试后续流程 |
| 题解与代码生成 | 调用 DeepSeek，校验结构化答案，保存中文题解和 C++17 源码 |
| 编译与测试 | native 本机执行或 Docker 执行；样例比较和单独提供输入运行 |
| 有限修复 | 将编译、运行或输出差异反馈给模型，在共享预算内生成新候选 |
| 批量评测 | 固定题集的获取率、生成率、编译率、样例通过率和调用成本 |
| 对拍 | 运行用户提供的参考程序，保存输出差异和首个反例 |
| 远程评测 | 个人账号网页登录、源码快照提交、原站记录关联、状态查询与等待 |
| 调用日志 | 每次模型请求独立保存 JSON，包含实际 prompt、模型、返回结果与用量 |

### OJ 适配范围

| OJ | 题目标识示例 | 题面与提交现状 |
| --- | --- | --- |
| 洛谷 | `P1001`、`luogu:P1048`、官方题目 URL | 读取公开页面的结构化题面；远程提交使用原站文件上传页面，可等待人工验证码 |
| AtCoder | `atcoder:abc100_a`、`atcoder:practice/practice_1`、官方任务 URL | 优先英文题面，支持部分历史任务编号解析；远程提交使用登录后的表单 |
| Codeforces | `cf:4A`、`cf:123A1`、官方题目 URL | 解析题目页面；网页提交，状态查询使用公开 API；开发环境曾返回 HTTP 403 |

当前生成和本地运行以普通标准输入输出题、C++17 为主。明确无输入、要求程序输出结果的填空题可以执行并记录实际输出；交互题、输出答案包和专用 checker 不在通用求解验证范围内。

## 快速开始

### 1. 获取项目

```powershell
git clone https://github.com/HZJ417/Algo-Agent.git
cd Algo-Agent
```

私有仓库需要使用有访问权限的 GitHub 账号。也可以下载代码后，在项目根目录打开 PowerShell。

### 2. 在 Windows 配置环境

```powershell
.\install.cmd
```

安装器在项目内准备 Node.js、pnpm 和完整 C++ 工具链，安装锁文件指定的依赖，然后执行 TypeScript 检查和一次真实的 C++17 编译运行自检。

- 需要 64 位 Windows、PowerShell 和可用网络；准备约 1 GB 或更多工具存储空间。
- 优先复制本机已有的完整工具；缺少时下载便携工具，校验对应的 SHA256。
- 工具保存到 `.tools/`，依赖缓存保存到 `.pnpm-store/`。
- 不需要管理员权限，不修改系统 PATH 或注册表；已有 `.env` 会保留。
- 安装后的默认 runner 为 `native`，用于本机开发测试。

可选安装参数：

```powershell
# 同时安装项目内 Chromium，用于个人账号登录和提交
.\install.cmd -Browser

# 默认使用 Docker；引擎与镜像仍需另行准备
.\install.cmd -Runner docker

# 本地工具缺失时，跳过系统工具复用，改用下载
.\install.cmd -DownloadTools
```

已有 Chrome 或 Edge 时可以直接用于远程提交，不必额外下载 Chromium。运行不依赖 Codex 应用或全局 pnpm。

### 3. 配置模型

安装器会在 `.env` 不存在时复制 `.env.example`。编辑 `.env`，至少填写：

```dotenv
DEEPSEEK_API_KEY=填写你自己的密钥
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_MODEL=deepseek-flash
```

`deepseek-flash` 是项目当前代码的默认模型参数。请按你的服务端实际支持情况调整 `DEEPSEEK_MODEL`；README 不保证某个模型名永久可用。配置完成或修改后，重新启动程序。

### 4. 启动并解一道题

```powershell
.\start.cmd
```

```text
你 > 给我讲解一下洛谷 P1048，生成 C++17 代码
你 > 为什么物品要倒序枚举？
你 > 测试刚才生成的代码
```

也可以跳过交互，直接执行一次任务：

```powershell
.\start.cmd solve P1048 --runner native --checker tokens
```

成功后终端会给出题解路径、源码路径、`run-id` 和实际验证状态。生成需要模型 Key；题面获取、已有代码测试、远程账号命令和远程提交不需要模型 Key。

### 已有 Node.js 的安装方式

要求 Node.js **≥ 22.18.0**，项目直接运行 TypeScript，无需先编译为 JavaScript：

```powershell
pnpm install --frozen-lockfile
# 仅在 .env 不存在时执行，避免覆盖已有配置
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
pnpm start
```

也可使用 `npm install`，随后执行 `npm start`。这些方式不会自动配置 C++ 编译器或安装浏览器；未经过 `install.cmd` 配置时默认 runner 为 `auto`。

没有 API Key 时，可以先运行离线 Agent 演示：

```powershell
.\.tools\node\node.exe examples/offline.ts
# 全局 Node.js 或 pnpm 已可用时，也可执行 node examples/offline.ts / pnpm demo
```

该演示使用假模型，实际执行同一套 Agent 工具循环，计算 `23 × 19 = 437`，不访问模型 API。

## 交互式使用

直接执行 `.\start.cmd` 进入聊天。程序记住当前题目和本会话最近一次成功生成的 `run-id`，后续追问不必重复题号。

```text
你 > 获取 atcoder:abc100_a 的题面
你 > 给这道题生成中文题解和代码，不要运行
你 > 测试刚才生成的代码
你 > 用输入 1 2 运行刚才的程序，告诉我实际输出
你 > 准备把刚才的代码提交到洛谷 P1001
```

| 交互命令 | 用途 |
| --- | --- |
| `/help` | 显示常用示例 |
| `/reset` | 清空对话及当前题目、运行、提交记忆；不删除已保存文件 |
| `/runner native` | 当前会话使用本机编译运行 |
| `/runner docker` | 当前会话使用 Docker |
| `/runner auto` | 使用可用 Docker，缺失时不自动切换本机执行 |
| `/account login luogu` | 打开官方网页登录个人账号 |
| `/submit P1001 main.cpp` | 提交本地文件并等待评测 |
| `/status <local-id>` | 查询一次原站记录 |
| `/watch <local-id>` | 持续查询原站记录 |
| `/exit` | 退出 |

运行任务时按 Ctrl+C 中止当前任务；空闲时按 Ctrl+C 退出。中止不会回滚已经保存的文件，也不能撤回原站已经接受的提交。

自然语言交互需要模型 Key，即使该轮只打算调用一个工具。如果只做账号登录、题面获取或已有代码执行，可使用下面的独立子命令。

## 命令行使用

下文的 `<run-id>`、`<local-id>` 是占位符，使用时替换为程序返回的真实编号。前者代表本地解题运行，后者代表一次远程提交意图。

### 命令速查

| 命令 | 用途 | 需要模型 API Key |
| --- | --- | --- |
| `fetch` | 获取或导入题面 | 否 |
| `solve` | 生成、验证并有限修复 | 是 |
| `test` | 重新编译并比较已有运行的样例 | 否 |
| `run` | 对已有运行提供 stdin，记录实际输出 | 否 |
| `eval` | 对固定题集批量求解评测 | 是 |
| `stress` | 与参考 C++ 程序对拍 | 否 |
| `doctor` | 检查环境，可选检查网络 | 否 |
| `account` | 登录、检查、列出、移除个人账号绑定 | 否 |
| `prepare` / `submit` | 保存提交快照 / 实际发送源码 | 否 |
| `status` / `watch` / `attach` | 查询、等待、关联原站提交记录 | 否 |

`.\start.cmd --help` 显示命令帮助。全局 Node.js 已配置时，入口也可写为 `node --env-file-if-exists=.env src/cli.ts ...`。

### 获取题面

```powershell
.\start.cmd fetch P1001
.\start.cmd fetch atcoder:abc100_a
.\start.cmd fetch cf:4A --refresh
.\start.cmd fetch https://www.luogu.com.cn/problem/P1048
.\start.cmd fetch --file examples/problems/a-plus-b.md
```

题面缓存有效期为 24 小时，`--refresh` 强制重新获取。进程内按站点间隔请求，保留原始页面、规范化题面及来源 hash。题面字段不完整时报告解析错误，不凭缺失字段判断题号不存在，也不补造样例。

AtCoder 的部分历史任务可通过官方任务列表解析真实 slug；无法映射时，请提供完整任务 URL。私有题面、需要登录的题面、图片含义以及站点访问限制不保证能自动处理。

### 本地题面导入

支持本项目格式的 `problem.json` 或 Markdown。JSON 请参照 `fetch` 生成的文件和 `src/competitive/types.ts` 中的 schema。最小 Markdown 示例：

````markdown
# A + B

## 题目描述
输入两个整数，输出它们的和。

## 输入格式
一行两个整数 a、b。

## 输出格式
输出 a + b。

## 数据范围
-10^9 ≤ a, b ≤ 10^9。

## Sample Input 1
```text
1 2
```

## Sample Output 1
```text
3
```
````

完整示例见 [examples/problems](examples/problems)。导入本地题面不代表建立了原站题号映射；提交本地题的生成结果时需要显式指定目标 OJ 题号。

### 生成题解与代码

```powershell
.\start.cmd solve P1048 --runner native --checker tokens
.\start.cmd solve --file examples/problems/a-plus-b.md --runner native
.\start.cmd solve atcoder:abc100_a --verify none
.\start.cmd solve P1048 --max-calls 6 --max-tokens 64000 --max-repairs 2
```

模型通过 `submit_solution` 工具登记结构化候选，字段包括思路、正确性论证、复杂度、注意事项与源码。**这里的 submit_solution 只保存本地答案，不向 OJ 发送代码。** 编译或样例失败时，工作流按配置反馈错误并生成新候选；每轮题解与源码保存在同一版本目录。

| 求解参数 | 默认值与含义 |
| --- | --- |
| `--language cpp17` | 生成和本地执行当前只支持 C++17 |
| `--model <name>` | 覆盖本次生成使用的模型参数 |
| `--verify samples\|none` | 默认 `samples`；`none` 只生成 |
| `--max-calls <n>` | CLI 每道题默认最多 10 次模型请求 |
| `--max-tokens <n>` | 默认累计 64000 Token，含输入与输出用量 |
| `--max-repairs <n>` | 默认最多修复 2 次，可设为 0～10 |
| `--runner auto\|docker\|native` | 选择验证环境 |
| `--checker exact\|tokens\|float` | 指定本地输出比较方式 |
| `--time-limit <ms>` / `--memory <MiB>` | 覆盖 runner 的运行限制；native 无完整内存隔离 |
| `--json` | 输出结构化结果 |

整道题默认时限为 5 分钟。Token 阈值根据已返回的服务端 usage 累计，达到后停止下一次请求，单次请求仍可能越过阈值；usage 缺失时标记统计不完整。HTTP 认证或网络错误不自动重试，环境缺失不会触发无意义修复。

SDK 的 `solveProblem()` 默认最多 6 次模型请求，且默认只生成；CLI 和交互入口会显式传入各自预算与样例验证设置。

### 测试、运行和环境检查

```powershell
.\start.cmd test <run-id> --runner native --checker tokens
.\start.cmd run <run-id> --input-file .\input.txt --runner native
.\start.cmd doctor
.\start.cmd doctor --network
```

`test` 比较保存的题面样例；`run` 记录指定输入对应的 stdout、stderr 和进程结果。普通题执行 `run` 必须提供输入文件，明确无输入的题可以省略。两者均不重新生成代码，也不覆盖历史验证记录。

### 固定题集评测

```powershell
.\start.cmd eval examples/benchmarks/basic.json --runner native --checker tokens
.\start.cmd eval examples/benchmarks/basic.json --max-batch-calls 30 --max-batch-tokens 300000
```

内置题集覆盖求和、贪心、二分、最短路和背包，用于验证功能链路。自定义题集示例：

```json
{
  "name": "my-benchmark",
  "problems": [
    { "id": "sum", "category": "arithmetic", "file": "../problems/a-plus-b.md" },
    { "id": "knapsack", "category": "dp", "ref": "luogu:P1048" }
  ]
}
```

每项 `id` 必须唯一，`file` 和 `ref` 二选一；文件路径相对于题集 JSON。默认整批预算为 60 次模型请求、500000 Token。报告记录每题状态、耗时、用量和 run-id，以及各阶段成功率；单题失败不直接终止整批，分母为 0 的比例为 `null`。这些指标不等于隐藏测试 AC 率。

### 可复现对拍

```powershell
# 内置 sum-pair-v1 输入生成器，仅适用于求和题
.\start.cmd stress <sum-run-id> --reference examples/reference/sum.cpp --cases 30 --seed 42 --runner native --checker tokens

# 其他题型使用自己的具体输入集
.\start.cmd stress <run-id> --reference .\brute.cpp --inputs .\inputs.json --runner docker --checker tokens
```

`inputs.json` 为字符串数组，例如 `["1 2\n", "-10 5\n"]`。先运行参考程序，再以其实际输出比较候选程序。保存输入、种子、源码 hash、执行报告和首个反例；默认总时限 5 分钟，上限 1000 组输入、合计约 2 MB。参考程序由用户提供，对拍通过不证明参考算法正确。

## 个人账号与远程提交

这部分直接操作原 OJ，不经过 VJudge 中转。VJudge 的个人账号绑定、状态检查和回执关联方式为设计参考，调研见 [相关文档](docs/vjudge-personal-account-research.md)。

### 登录并提交本地文件

```powershell
.\start.cmd account login luogu
.\start.cmd account status luogu
.\start.cmd submit P1001 .\examples\reference\sum.cpp
```

`account login` 打开独立浏览器窗口，你在官方页面输入账号并完成验证；识别登录身份后保存会话并关闭窗口，最多等待 5 分钟。其他站点使用 `account login atcoder` 或 `account login codeforces`。

在交互模式中对应写法为：

```text
你 > /account login luogu
你 > /submit P1001 main.cpp
你 > /submit P1001 "D:\my code\main.cpp"
```

直接文件提交采用 **`/submit [题号] [文件名]`**，默认提交并查询评测，无需 `--file`、`--watch`。文件路径可为绝对路径；通过 `start.cmd` 启动时，相对路径基于项目根目录。

### 提交生成结果或先准备快照

```powershell
# 从本地运行读取 main.cpp 和目标题号
.\start.cmd submit --run <run-id> --watch

# 本地导入题需要显式指定原站目标
.\start.cmd submit P1001 --run <run-id> --watch

# 只准备，检查后再发送同一份快照
.\start.cmd prepare P1001 --file .\main.cpp
.\start.cmd submit --prepared <local-id> --watch
```

也可以在聊天中明确要求“把刚才的代码提交到洛谷 P1001 并查询评测结果”。工具先保存快照，再执行一次提交；“只准备”“不要提交”及询问操作方法的指令不会实际发送。自然语言提交使用明确动词句式识别，无法识别时可使用 `/submit`。模型可读取的文件参数限于 Agent 工作目录；提交其他目录文件请使用直接命令。

### 洛谷验证码

洛谷通过原站“提交文件”页面接收源码，程序自动选择语言并触发提交。如果原站明确返回验证码拒绝，**在已打开的同一浏览器窗口手动完成验证**；原生页面继续提交后，程序自动取得回执并进入评测查询。不要另开页面重复提交。

人工验证最多等待 5 分钟，有界限制验证续交次数；程序不自动识别或绕过验证码。关闭窗口、取消或超时会保存对应状态。网站验证结果不写入模型日志或提交产物。

### 账号与语言选项

```powershell
.\start.cmd account list
.\start.cmd account login luogu --account practice
.\start.cmd submit P1001 .\main.cpp --account practice
.\start.cmd account logout luogu --account practice
```

默认账号别名为 `personal`。`account list` 展示已保存绑定，实时检查使用 `account status <oj>`。`logout` 删除本项目的本地绑定，不主动退出其他浏览器会话。

远程默认语言为 `cpp17`，从原站当前语言列表匹配。存在多个候选时会列出选项，此时用 `--language "页面完整语言名"` 或 `--language <ID>` 明确选择；语言 ID 不跨站通用。

### 查询与异常恢复

```powershell
.\start.cmd status <local-id>
.\start.cmd watch <local-id> --timeout 180
.\start.cmd attach <local-id> --submission <原站数字编号>
```

提交前保存实际发送的源码快照、SHA256、账号、题号和意图。源码 CRLF 统一为 LF，之后不重新读取可能已变化的原始文件。浏览器发送时还会检查题号、语言和源码是否匹配快照。

| 状态 | 含义与处理 |
| --- | --- |
| `prepared` | 已保存快照，尚未发送 |
| `submitting` | 已登记发送意图；进程中断后需要核查是否取得回执 |
| `submitted` / `judging` | 已关联原站记录，尚未获得确定终态 |
| `judged` | 获得已识别的终态；具体 verdict、分数以原站结果为准 |
| `needs_login` | 绑定不存在、登录失效或身份不匹配，需要重新登录 |
| `needs_verification` | 人工验证尚未完成，可在核查后重新发起操作 |
| `rejected` | 站点明确拒绝，或本地校验阻止发送 |
| `unknown` | 可能已发出但无可靠回执；先检查原站，不自动重交 |

`watch` 默认等待 180 秒，查询间隔逐步退避。超时只停止等待，不取消原站提交；以后可继续查询。查询失败保留已有结果，未知状态不默认当成终态，Codeforces 的 PRETESTS 不当作最终系统测试 AC。

有原站编号但本地未取得回执时，用 `attach` 恢复关联。该操作核验账号、题号、可获得的语言及源码 hash；源码不可访问或不一致时拒绝关联。也支持先 `prepare`、在原站手动提交，再 `attach` 收录。

同一工作目录按原站账号加跨进程锁。进程异常退出留下锁时，先核查原站，再执行 `account unlock <oj>`；程序拒绝清除仍存活进程的锁。

## 配置说明

| 变量 | 代码默认值 | 作用 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` | 无 | 聊天、生成和批量求解需要的模型 Key |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | 服务根地址；兼容末尾 `/v1`，不要填完整 completions 路径 |
| `DEEPSEEK_MODEL` | `deepseek-flash` | 实际请求中的模型参数 |
| `DEEPSEEK_THINKING` | `disabled` | `disabled` 或 `enabled` |
| `DEEPSEEK_REASONING_EFFORT` | `high` | `low`、`high`、`max`，仅思考模式启用时发送 |
| `DEEPSEEK_MAX_TOKENS` | `4096` | 单次请求输出上限，与求解累计预算不同 |
| `DEEPSEEK_TIMEOUT_MS` | `120000` | 单次模型请求超时，单位毫秒 |
| `AGENT_MAX_TURNS` | `10` | 普通聊天每次任务最大模型请求轮数 |
| `AGENT_WORKSPACE` | `.agent-workspace` | 题面、运行和远程提交产物根目录，亦为模型文件工具根目录 |
| `AGENT_LOG_DIR` | `logs/llm` | 模型调用 JSON 日志目录 |
| `AGENT_RUNNER` | `auto` | `auto`、`docker`、`native` |
| `AGENT_CPP_COMPILER` | `g++` | 本机 C++ 编译器，可填完整路径 |
| `AGENT_DOCKER_IMAGE` | `gcc:14` | 需要提前拉取的 Docker 镜像 |
| `AGENT_BROWSER_CHANNEL` | 自动选择 | `chromium`、`chrome` 或 `msedge` |
| `PLAYWRIGHT_BROWSERS_PATH` | `.tools/browsers` | 项目浏览器查找位置，相对进程工作目录 |

`start.cmd` 从 `.tools/environment.json` 加载本地工具路径及 runner，且始终在项目根目录启动。已有进程环境变量优先；安装器设置的 runner 和编译器也会优先于 `.env` 同名值。默认安装后的 runner 是 `native`，直接运行 Node.js 且没有覆盖配置时是 `auto`。

模型请求使用 `POST /chat/completions`、Bearer 认证和 `stream:false`。思考模式与工具调用所需的历史字段由 Provider 处理。有关服务端支持的模型和参数，请查阅 [DeepSeek 官方文档](https://api-docs.deepseek.com/)。

## 本地执行与结果判定

### 执行环境

| runner | 行为 | 隔离范围 |
| --- | --- | --- |
| `native` | 本机 g++ 编译，在临时目录执行 | 限制时间和输出、处理取消、清理子进程环境；没有宿主文件、网络、内存或进程数量隔离 |
| `docker` | Linux 容器内编译运行 | 禁网、只读根文件系统、非 root、去 capabilities、限制 CPU/内存/进程，仅挂载临时工作目录 |
| `auto` | 使用可用的 Docker 引擎和已有镜像 | 不自动降级为 native；环境缺失报告 `not_run` |

Docker 需要先准备 Linux 引擎及镜像：

```powershell
docker pull gcc:14
.\start.cmd doctor
.\start.cmd solve P1048 --runner docker --checker tokens
```

镜像不会由 runner 自动拉取。编译默认最多 30 秒，运行时默认采用题面时间限制，缺失时为 2000 ms；默认内存配置 512 MiB，输出上限约 1 MB。native 不声称实现该内存上限，本地墙钟耗时也不等于 OJ CPU 时间。

### 输出比较与状态

- `exact`：统一 CRLF，忽略末尾换行，保留其他空白差异；题面未指定 tokens 时通常采用此模式。
- `tokens`：按空白分词比较，适合允许空白差异的样例。
- `float`：逐 Token 比较，数值允许显式指定的绝对或相对误差。

```powershell
.\start.cmd test <run-id> --checker float --absolute-tolerance 0.000001 --runner native
```

`sample_passed` 只表示已收集样例通过；`executed_unverified` 表示程序执行成功但未比较标准答案。无样例的无输入题可以得到后者，不能因此报告样例通过。没有可执行测试时是 `not_run`，不把空测试集当通过。

其他状态包括 `compile_error`、`runtime_error`、`wrong_answer`、`time_limit`、`output_limit`、`memory_limit`、`infrastructure_error`、`unsupported` 和 `cancelled`。报告保留实际退出码、输出、编译诊断和比较差异。

## 日志与产物

### 模型调用日志

默认每次真实模型请求保存一个 `logs/llm/<UTC时间>_<UUID>.json`。一次任务包含多轮工具调用或修复时，会产生多个文件。

| 字段 | 内容 |
| --- | --- |
| `model` / `prompt` | 请求使用的模型参数和完整消息数组 |
| `request` | 请求 URL、实际 JSON 请求体和工具定义，不含认证请求头 |
| `response` | HTTP 状态码及返回体，包括回答、思考内容、工具调用和 Token 用量 |
| `status` / `error` | `pending`、`success`、`error` 及失败原因 |
| `context` | 如有则关联聊天/解题 run-id、题号、generate/repair/chat 阶段及候选轮次 |
| 时间与编号 | 请求 ID、起止时间和持续时间 |

请求发出前先落盘 `pending`，完成后更新。网络错误、HTTP 错误和取消也会记录；进程被强制终止可能留下 `pending`。日志目录不可写时，不发出无法记录的请求。配置的 API Key 和认证字段会脱敏，但**对话、题面、源码和工具结果仍是日志内容**，分享前需要检查。

```powershell
# 查看最新一条模型调用日志
Get-ChildItem .\logs\llm\*.json |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1 |
  Get-Content -Raw -Encoding UTF8
```

SDK 可在隔离测试中通过 `DeepSeekProvider` 的 `logDir: null` 关闭 HTTP 日志。离线假模型不产生 HTTP 日志。

### 工作目录

```text
.agent-workspace/
├─ problems/<oj>/<contest>/<problem>/
│  ├─ source.html                 获取的原始题目页面
│  ├─ problem.json                规范化题面、来源、样例、约束和 hash
│  └─ statement.md                可阅读题面
├─ runs/<run-id>/
│  ├─ problem.json                本次解题使用的题面快照
│  ├─ manifest.json               模型、预算、调用编号、候选和进度
│  ├─ attempts/001/               结构化答案、题解、源码及验证报告
│  ├─ attempts/002/               修复后候选，存在时保存
│  ├─ solution.json / solution.md 最终选定答案
│  ├─ main.cpp                    最终选定源码
│  ├─ report.json                 解题结果报告
│  ├─ tests/                      后续 test 的历史报告
│  ├─ executions/                 run 的输入、输出及执行报告
│  └─ stress/                     对拍输入、参考输出与反例
├─ evaluations/<evaluation-id>/   题集快照和批量报告
├─ submissions/<local-id>/
│  ├─ main.cpp                    实际准备发送的源码快照
│  ├─ request.json                账号、题号、语言、hash、意图与状态
│  ├─ receipt.json                取得回执后保存原站编号与链接
│  ├─ result.json                 查询得到的最近评测结果
│  └─ events/                     状态事件 JSON
├─ submission-locks/             远程账号操作锁
└─ remote-rate-limit/            Codeforces 查询限速记录
```

实际文件取决于流程是否执行到相应阶段。一次请求失败或中止，已经保存的题面、候选和提交记录仍会保留。

### 凭据存储

个人 OJ 绑定的完整浏览器会话使用 **Windows 当前用户 DPAPI** 加密，保存于 `%LOCALAPPDATA%\MiniPiAgent\accounts\<工作目录标识>\`，不放入模型可读取的工作目录，不保存持久化浏览器用户配置目录。模型只接收非敏感身份信息与提交回执。

凭据按工作目录划分：移动项目或改变 `AGENT_WORKSPACE` 后，原绑定不会自动出现在新位置，需要重新登录。DPAPI 能保护落盘数据，但不隔离同一 Windows 用户运行的进程；native 程序拥有宿主权限，不应与不可信生成程序混用。需要隔离时使用 Docker runner。

`.env`、日志、工作目录、依赖、工具和下载的调研原始资源已加入 `.gitignore`。测试 fixtures 是用于解析回归的公开页面或合成数据，来源说明见 [fixtures 文档](tests/fixtures/oj/README.md)。

## 架构与扩展

```mermaid
flowchart TD
    User[命令行或自然语言] --> Entry[CLI / Interactive Session]
    Entry --> Agent[Agent 消息与工具循环]
    Agent <--> Model[DeepSeek Provider]
    Model --> Logs[每次请求 JSON 日志]
    Agent --> Fetch[题面适配与本地导入]
    Fetch --> Problem[Problem schema / 缓存]
    Agent --> Solve[独立求解工作流]
    Problem --> Solve
    Solve --> Candidate[中文题解 / C++17 候选]
    Candidate --> Runner[native / Docker 验证]
    Runner -->|可修复错误与剩余预算| Solve
    Entry --> Remote[账号与远程提交服务]
    Agent --> Remote
    Candidate --> Remote
    Remote --> Browser[浏览器会话 / 人工验证]
    Browser --> OJ[原 OJ 提交与评测]
    OJ --> Receipt[回执 / 状态 / 本地产物]
```

### 代码目录

```text
src/
├─ agent.ts                  消息历史、工具循环、事件、取消
├─ types.ts                  Provider / 消息 / 工具协议
├─ config.ts                 环境变量与默认值
├─ providers/deepseek.ts      HTTP 模型适配
├─ call-log.ts               模型请求日志与脱敏
├─ tools.ts                  计算、时间、工作目录文件工具
├─ cli.ts                    主入口、交互命令分发
└─ competitive/
   ├─ chat.ts                交互记忆和竞赛工具注册
   ├─ cli.ts                 fetch / solve / test / run / eval / stress
   ├─ types.ts               题面和结构化题解 schema
   ├─ problem-ref.ts         题号与官方 URL 解析
   ├─ oj/                    题面获取与各站解析
   ├─ workflow.ts            生成、验证、预算与有限修复
   ├─ runner/                本机、容器和输出比较
   ├─ evaluate.ts / stress.ts 批量评测与对拍
   ├─ artifact-store.ts      产物写入
   └─ remote/                凭据、登录、源码提交、回执与状态
scripts/                     安装、启动与环境自检
examples/                    离线 Agent、题面、题集及参考程序
tests/                       协议、解析、执行与远程浏览器回归
docs/                        开发方案、VJudge 调研和实施记录
```

### Agent 核心与工具

每次 `prompt()` 追加用户消息，请求模型；若返回工具调用，逐个校验参数并执行，将工具结果按 `tool_call_id` 回传，直到得到最终回答或达到轮数限制。同一实例保留多轮历史，拒绝并发任务；失败任务不提交本轮消息历史，已发生的工具副作用不会回滚。

交互工具包括 `get_problem`、`solve_problem`、`test_solution`、`run_solution`、`prepare_submission`、`submit_to_oj`、`get_submission_status`，以及 `calculate`、`get_time`、`read_file`、`write_file`。工具返回成功或错误，模型应依据真实结果继续工作。

事件包括 `agent_start`、`turn_start`、`message_end`、`tool_start`、`tool_end`、`agent_error`、`agent_end`。通过 `subscribe()` 观察流程；单次自然语言任务加 `--json` 时输出 JSONL 事件：

```powershell
.\start.cmd --json "计算 23 乘 19"
```

命令行子命令的 `--json` 输出对应命令的结构化结果，与聊天的事件流不同。当前响应按完整消息返回，不实现 token 流式显示。

### 添加工具或替换模型

公共编程接口从 `src/index.ts` 导出。下面的代码可保存为 `examples/custom.ts`：

```typescript
import { Agent, DeepSeekProvider, defineTool, loadConfig } from "../src/index.ts";

const echo = defineTool({
  name: "echo",
  description: "返回输入文本。",
  parameters: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
    additionalProperties: false,
  },
  parse(input: unknown) {
    if (!input || typeof input !== "object" || !("text" in input)
      || typeof input.text !== "string") {
      throw new Error("text 必须是字符串");
    }
    return { text: input.text };
  },
  execute({ text }) { return { text }; },
});

const config = loadConfig();
const agent = new Agent({
  provider: new DeepSeekProvider(config.provider),
  tools: [echo],
  maxTurns: config.maxTurns,
});
agent.subscribe(event => console.log(event));
console.log((await agent.prompt("使用 echo 返回 hello")).content);
```

```powershell
.\.tools\node\node.exe --env-file-if-exists=.env examples/custom.ts
```

`parameters` 是给模型的 schema，`parse()` 是实际运行时校验，两者都需要。异步工具应传递 `execute()` 收到的 `signal`，返回值应能 JSON 序列化。

替换模型时实现 `ModelProvider.complete(messages, tools, signal)`；可返回固定响应做离线测试。新增 OJ 需要分别扩展题号解析、题面解析和远程提交适配，不能用“题面已支持”代替“账号提交已验证”。

## 开发验证

全局 Node.js 和 pnpm 可用时：

```powershell
pnpm typecheck
pnpm test
pnpm check
```

只有项目内工具时：

```powershell
.\.tools\node\node.exe node_modules/typescript/bin/tsc --noEmit
$env:AGENT_CPP_COMPILER = (Resolve-Path .\.tools\compiler\bin\g++.exe).Path
.\.tools\node\node.exe --test --test-concurrency=1 tests/*.test.ts
```

测试包括工具循环、消息历史、取消、Provider 协议、日志脱敏、题面 fixtures、schema、预算与修复、实际 g++ 编译运行、对拍，以及真实浏览器配合模拟 OJ 的登录身份检查、提交和验证码续交。普通测试不需要模型 Key；Docker 集成测试需要可用 Linux 引擎和镜像，部分浏览器集成测试按本机 Chrome 条件跳过。

截至 **2026-12-03**，最近一次上传前验证结果为：类型检查通过，串行运行 85 项测试，84 项通过、1 项 Docker 测试因环境缺失跳过。曾在 Windows 并发测试中遇到临时目录清理 `ENOTEMPTY`，可使用上述串行方式复查。

已有实测覆盖洛谷和 AtCoder 的部分公开题面、DeepSeek 生成、本地 C++ 编译与样例验证、小型固定题集和对拍。三站远程适配器通过模拟站点浏览器测试；真实洛谷提交曾到达验证码环节，**尚无完成验证码后取得最终 OJ 评测的真实账号验收记录**。这些证据用于说明 Demo 功能，不构成通用解题能力或隐藏测试正确率评估。

## 常见问题

| 现象 | 检查与处理 |
| --- | --- |
| PowerShell 找不到 pnpm | 运行 `install.cmd`，之后使用 `start.cmd`；启动不依赖全局 pnpm |
| `fetch failed`、连接重置或超时 | 检查网络、代理和 `DEEPSEEK_BASE_URL`；Provider 会输出可识别的连接原因 |
| 模型 HTTP 401 | 检查 `.env` Key、请求服务及同名系统环境变量，修改后重启；已有环境变量优先 |
| 回答自称其他模型 | 检查日志中的请求地址、`model` 与服务端返回；自我介绍文本不能证明真实模型身份 |
| OJ 返回 403、题面获取失败 | 使用 `doctor --network` 排查，或通过本地题面导入继续测试；程序不保证解除站点限制 |
| 题面字段缺失 | 检查具体解析字段和原站页面；不要仅据此断言题号不存在或必须登录 |
| 验证状态 `not_run` | 检查 runner；auto 不会退回本机，可准备 Docker 或显式选 native |
| 浏览器无法启动 | 安装 Chrome/Edge，或运行 `install.cmd -Browser`；可设置 `AGENT_BROWSER_CHANNEL` |
| 洛谷需要人机验证 | 保持提交窗口打开，手动完成原站验证，等待程序继续；不要重复发送同一份源码 |
| 提交状态 `unknown` | 先核查原站记录，用 `status` 或 `attach` 恢复，不直接自动重交 |
| 提交锁占用 | 确认旧进程与原站状态，再使用 `account unlock <oj>`；活跃进程锁不能清除 |
| 移动项目后找不到依赖 | Windows pnpm 链接可能指向旧路径，重新运行安装器；离线恢复可用本地 pnpm `install --force --offline --ignore-scripts --store-dir .pnpm-store` |
| 移动项目后账号列表为空 | 绑定按工作目录隔离，重新执行 `account login <oj>` |

## 当前限制

- 主要安装和登录环境是 Windows。Agent 核心可独立运行，但其他操作系统的安装、完整执行链路未验收；账号存储当前只实现 Windows DPAPI，没有明文降级。
- 远程站点页面、表单、语言列表和验证机制可能变化，适配器是基于当前网页的实现，不是各站承诺稳定的开放提交 API。
- 只抓取公开题面，题面抓取不会自动复用个人提交浏览器的登录态。绑定账号不代表可访问所有私有题或比赛。
- 没有通用隐藏测试下载、交互题运行器或完整 special judge，也不保证识别题目中所有图片、附件和外部资源。
- native 执行与文件路径检查均不是操作系统沙箱；模型文件工具只检查工作目录和链接边界，不能抵御恶意同用户进程或文件竞争。
- 暂无 Web UI、完整 TUI、跨进程聊天恢复、上下文压缩、MCP 服务或自动无限重交。`/reset` 和重启会清除会话记忆，落盘产物仍保留。

更多设计资料：[竞赛 Agent 开发方案](docs/competitive-agent-plan.md) · [远程提交方案](docs/oj-submission-plan.md) · [VJudge 调研](docs/vjudge-personal-account-research.md) · [实施记录](docs/implementation-status.md)。
