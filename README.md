# Algo-Agent

洛谷无输入结果填空题（如 P12345）已支持获取与生成代码：空输入格式及空样例在原题明确说明无输入/结果填空时视为合法，提示缺少样例且不报告验证通过。缺失字段错误会指明字段路径，不据此认定题号不存在或需要登录。

TypeScript 算法竞赛 Agent：根据 AtCoder / Codeforces / 洛谷 P 题号获取题面，调用 DeepSeek 生成中文题解和 C++17 代码，编译运行样例、有限次数自动修复，并支持固定题集评测和可复现对拍。借鉴 [Pi Agent Core](https://github.com/earendil-works/pi/tree/main/packages/agent) 的有状态 Agent、工具循环和事件订阅思路，独立实现，不依赖 Pi SDK。

使用 Node.js 原生 `fetch` 请求 DeepSeek；Cheerio、Turndown、Zod 分别用于题面 DOM 解析、Markdown 转换和运行时校验。需要 **Node.js ≥ 22.18**（推荐 24 LTS），直接运行 TypeScript。当前工作目录已安装依赖；全新检出项目时先执行 `pnpm install` 或 `npm install`。

## 快速运行

在本目录打开 PowerShell：

```powershell
.\install.cmd
# 编辑 .env，填入自己的 DEEPSEEK_API_KEY
.\start.cmd
```

`install.cmd` 在项目 `.tools/` 下配置便携 Node.js、npm/pnpm 和完整 C++ 工具链。优先复制本机完整工具，缺少时从 Node.js 官方发行站和 w64devkit 官方 GitHub Release 下载并验证 SHA256；依赖按锁文件安装，最后运行类型检查和真实 C++17 编译/样例自检。无需管理员权限，不修改系统 PATH 或注册表，不依赖 Codex 内部命令，已有 `.env` 和 API Key 会保留。新安装可能需要约 1GB 空间。

安装成功后 `start.cmd` 优先使用 `.tools/node/` 和 `.tools/compiler/`，默认 native 本地运行。工具路径和默认 runner 写入 `.tools/environment.json`；仅影响当前启动进程。优先级：调用者已有环境变量 > 安装器本地配置 > `.env` 同名默认值。想改回隔离运行可用 `/runner docker` 或重新执行 `install.cmd -Runner docker`。`install.cmd -DownloadTools` 在本地工具缺失时跳过系统工具复用，改为下载。重复安装不会覆盖 `.env`。

项目工具目录：`.tools/node/`、`.tools/compiler/`、`.tools/package-manager/`、`.tools/downloads/`。均已加入 Git 忽略。当前机器已完成安装、自检，并验证在没有全局 node/g++/pnpm 的精简 PATH 中重复安装和启动；网络下载的完整工具链分支尚未另行实测，下载或 SHA256 校验失败会退出报错。

个人账号网页登录使用 Playwright。已有 Chrome/Edge 可直接使用；需要项目内浏览器时运行 `.\install.cmd -Browser`，将 Chromium 安装到 `.tools/browsers/`。可通过 `AGENT_BROWSER_CHANNEL=chrome|msedge|chromium` 指定浏览器；绑定与提交应使用同一种浏览器。

如果已有 `.env`，直接编辑即可，不要覆盖已有配置。`start.cmd` 不依赖 pnpm/npm，会自动查找 PATH 中的 Node.js、标准安装位置和当前用户的 Codex 内置 Node.js。可传入任务或 `--json`：

```powershell
.\start.cmd "请调用工具计算 23 乘 19"
.\start.cmd --json "请查询当前 UTC 时间"
.\start.cmd --help
```

Codex 内置的 pnpm 只在其工具环境中可用，外部 PowerShell 不一定能找到。如果本机已安装 pnpm/npm，也可以使用 `pnpm install` / `pnpm start` 或 `npm install` / `npm start`。Node.js 已在 PATH 中时可直接运行：

```powershell
node --env-file-if-exists=.env src/cli.ts
node --env-file-if-exists=.env src/cli.ts "请调用工具计算 23 乘 19，并将结果写入 result.txt，然后读取核对"
node --env-file-if-exists=.env src/cli.ts --json "请查询当前 UTC 时间"
```

交互命令：`/reset` 清空会话，`/exit` 退出，Ctrl+C 中止当前任务（空闲时退出）。`--json` 输出逐行 JSON 事件，方便测试程序采集。响应以整条消息返回，当前不实现 token 流式输出。

### 直接用自然语言解题

直接运行 `.\start.cmd` 就会进入算法竞赛交互模式，已注册 `get_problem`、`solve_problem`、`test_solution`、`run_solution` 工具，无需退出聊天再输入子命令：

```text
你 > 给我讲解一下洛谷的 P1234，生成 C++17 代码
你 > 为什么这个状态转移成立？
你 > 获取 atcoder:abc100_a 的题面
你 > 给这道题生成题解和代码，不要运行
你 > 测试刚才生成的代码
你 > 运行刚才生成的无输入程序，告诉我实际输出
```

会话会记住最后获取的题目及最后一次成功生成的 run-id，追问无需重复输入题号；`/reset` 同时清除这些状态。生成结果仍通过独立解题工作流保存到运行目录，聊天和生成阶段均记录 API 日志。额外要求如“用一维 DP”会传给解题工作流并保存在 manifest 中。

未安装项目环境时默认 runner=auto；运行 `install.cmd` 后默认 native。通过 `/runner auto`、`/runner docker` 或 `/runner native` 切换当前会话的验证模式；native 是无完整隔离的本机开发模式。`/help` 显示示例和命令。普通提问仍可使用计算、时间及工作目录文件工具。

没有 API Key 时先运行离线示例及测试：

```powershell
pnpm demo
pnpm check
# 依赖安装后也可直接使用 Node：
node examples/offline.ts
node --test tests/*.test.ts
```

离线示例使用确定性的假模型，但运行的是同一套真实 Agent 循环和计算工具，结果应为 437。

## 算法竞赛模式（P0～P5）

获取题面不需要 API Key，生成题解需要配置 `.env`。使用外部 PowerShell 时直接运行：

```powershell
.\start.cmd fetch atcoder:abc100_a
.\start.cmd solve atcoder:abc100_a
.\start.cmd solve luogu:P1048 --runner native --checker tokens
.\start.cmd fetch cf:4A
.\start.cmd solve cf:4A --language cpp17 --max-calls 6
.\start.cmd solve --file examples/problems/a-plus-b.md
.\start.cmd solve --file examples/problems/a-plus-b.md --model deepseek-flash --json
.\start.cmd doctor
```

支持官方题目 URL。Codeforces 支持 `cf:123A1` / `cf:123A2` 等带数字 index；AtCoder 标准题号如 `atcoder:abc100_a`，历史题目可用显式 `atcoder:practice/practice_1` 或完整 URL；猜测的字母 slug 返回 404 时按官方任务列表解析真实 slug。洛谷支持 `luogu:P1048`、`P1048` 或官方题目链接。

AtCoder 优先选择英文版本，保留公式、原始样例换行和样例解释；Codeforces 从题目页面解析正文，其官方 API 不提供完整题面。站点之间分别限速，同站请求至少间隔两秒；题面缓存有效期 24 小时，`--refresh` 强制更新。遇到 403、登录页、样例未配对或缺少数据范围时明确失败，可改用 `--file` 导入。

已完成 AtCoder `abc100_a` 的真实联网获取与 DeepSeek 生成、洛谷 P1001/P1048 的公开页面解析，以及 P1048 的生成—编译—样例验证。Codeforces 在当前网络返回 403；适配器通过合成页面结构测试，但尚未验证真实页面联网闭环。洛谷读取公开页面内 `lentille-context` JSON，并兼容旧页面的编码 JSON；不执行页面脚本，不把站点内部数据结构当作长期稳定 API。

`--file` 支持标准 `problem.json`（例如 fetch 的输出文件）或 Markdown。Markdown 需要 `# 标题` 及 `## 题目描述`、`## 输入格式`、`## 输出格式`、`## 数据范围`；样例使用 `## Sample Input 1` / `## Sample Output 1` 及代码围栏。可参考 `examples/problems/a-plus-b.md`。未知图片含义或特殊题型请先补充完整题面；交互题和输出答案题不进入普通解题流程。

模型必须通过 `submit_solution` 工具提交包含题意、思路、正确性论证、时空复杂度、实现注意事项及源码的完整对象；schema 校验失败会反馈给模型。每题独立会话，避免题目间上下文串用。模型自然语言声称完成并不算提交成功。

一次运行保存到 `.agent-workspace/runs/<run-id>/`：

```text
problem.json                  本次题面快照
manifest.json                 模型、题号、题面 hash、预算、调用 ID、状态
attempts/001/solution.json     结构化题解候选
attempts/001/solution.md       同版本中文题解
attempts/001/main.cpp          同版本源码
attempts/001/validation.json   实际编译/运行/比较报告
attempts/001/compile.log       编译诊断（执行验证后生成）
attempts/002/...               有限次数修复后的完整新版本
solution.json                 选定的最终候选
solution.md                   最终题解
main.cpp                      最终代码
report.json                   完成或错误报告
```

CLI 默认最多 10 次模型调用、最多修复 2 次、累计返回 usage 达 64000 Token 后停止下一次请求、整道题总时限 5 分钟；用 `--max-calls` / `--max-tokens` / `--max-repairs` 调整前三项。有效工具提交后立即结束该生成阶段，不额外请求结束语。预算跨修复轮次累计，401 等 API 失败不自动重试。Token 使用量由服务端响应提供，单次请求可能跨过累计阈值；缺少 usage 时报告 `usageComplete:false`，仍有调用次数和超时上限。`DEEPSEEK_MAX_TOKENS` 控制单次输出，复杂题可在 `.env` 中提高；思考模式遵循 `DEEPSEEK_THINKING`。SDK `solveProblem()` 为保持兼容默认只生成，传入 `verify:"samples"` 开启验证。

每次 API 日志有 `context.runId`、`problemKey`、`stage`（generate/repair）和 `attempt`（候选轮次），仍在 `logs/llm`；manifest 的 `callIds` 引用成功收到响应的调用，失败请求也能通过 runId 找到。验证或后续修复中断时，已保存的候选和题面快照仍可检查，失败不会回滚已生成文件。

## 编译验证与运行环境

CLI 默认 `--verify samples`，runner 取项目安装配置 / 环境变量，未配置时为 auto。`auto` 只使用可用的 Docker Linux 引擎和已有镜像，没有 Docker 时报告 `not_run`，不会自动降级。`install.cmd` 则显式配置 native，使安装后能直接本地运行。仅生成可使用 `--verify none`。

本机已有 g++ 14.2，暂无可用 Docker / WSL 发行版。当前可以显式选择本机开发模式：

```powershell
.\start.cmd solve P1048 --runner native --checker tokens --max-repairs 2
.\start.cmd test <run-id> --runner native --checker tokens
.\start.cmd doctor
.\start.cmd doctor --network
```

`native` 在独立临时工作目录编译，固定参数 `g++ main.cpp -std=c++17 -O2 -pipe -o main.exe`，不传递模型 API Key 环境变量；限制每次运行时间和合计 stdout/stderr 大小，超时/取消时终止进程树。**它不隔离宿主文件、网络、内存或进程数量**，应仅用于本机开发测试。`test` 不需要 API Key，会使用已保存源码重新编译，报告存放在运行目录的 `tests/<测试编号>/`，不覆盖历史测试。

隔离运行需先准备 Docker 的 Linux 引擎及镜像：

```powershell
docker pull gcc:14
.\start.cmd doctor
.\start.cmd solve P1048 --runner docker --checker tokens
```

Docker runner 使用禁网、只读根文件系统、去除 capabilities、禁止提权、非 root 用户、进程数/CPU/内存/交换内存限制，仅挂载临时源码/二进制目录，不挂载项目或 `.env`；每次编译和运行结束、超时或取消后按随机容器名清理。编译默认最多 30 秒、至少 512 MiB；运行默认题面时限（缺失时 2000ms）、512 MiB、输出上限 1MB，`--time-limit`（毫秒）/ `--memory`（MiB）可调整。容器启动开销预留 1500ms，不把本地墙钟时间当成官方评测 CPU 时间。镜像不自动拉取，报告记录镜像 ID。当前机器没有实跑 Docker 的条件，相应集成测试会跳过；参数及清理逻辑有测试，不能据此宣称隔离环境已实测。

比较器默认 `exact`（统一 CRLF、忽略末尾换行，保留其他空白差异），可显式 `--checker tokens` 按空白分词比较。浮点题需显式选择 float 及提供容差。交互题、输出答案题、已识别 special judge 不做通用判定。没有样例不会报告样例通过；明确无输入的结果填空题会以空 stdin 编译运行，报告 `executed_unverified`，记录真实输出但不宣称答案正确。

单独运行与验证答案分开：

```powershell
.\start.cmd run <run-id>
.\start.cmd run <run-id> --input-file input.txt
.\start.cmd run <run-id> --input-file input.txt --json
```

无输入题可省略 input-file，普通题必须提供 UTF-8 标准输入文件；原始样例比对使用 `test`。`run` / `test` 不需要 API Key，不会重新生成源码。执行报告保存到运行目录 `executions/<执行编号>/validation.json`，包含实际输入、源码 hash、编译信息、exitCode、stdout、stderr 和耗时。无输入题在 solve/test 流程中也能执行，成功状态为 `executed_unverified`，与 `sample_passed` 区分。

报告区分 `sample_passed`、`compile_error`、`runtime_error`、`time_limit`、`output_limit`、`memory_limit`（Docker OOM）、`infrastructure_error`、`unsupported`、`cancelled`、`not_run`。内存 OOM 以容器状态为依据，本机 runner 不声称检测内存上限。可修复的编译/运行/比较错误才反馈给模型；基础设施缺失不触发无意义修复。每轮保留原始样例、编译诊断、exitCode/signal、输出、耗时及差异；题解与代码始终来自同一候选。`sample_passed` 仅代表所收集样例通过，**不是 OJ AC**。生成、运行或修复不会自动向 OJ 提交；远程提交使用下面的独立命令。

## 个人账号登录、提交本地 cpp 与查询评测

远程命令不需要 DeepSeek API Key。先登录，再提交已有文件：

```powershell
.\start.cmd account login luogu
# 在打开的官方页面登录并完成验证；检测到身份后自动保存并关闭窗口
.\start.cmd account status luogu
.\start.cmd submit P1001 .\main.cpp
# 也可以提交本项目已生成的代码，目标题号来自该 run 的 problem.json
.\start.cmd submit --run <run-id> --watch
.\start.cmd status <local-id>
.\start.cmd watch <local-id> --timeout 180
```

AtCoder / Codeforces 使用 `account login atcoder|codeforces`，题号分别如 `atcoder:abc100_a`、`cf:4A`。适配器已加入，当前真实账号联调尚未完成；Codeforces 此前在本机网络返回 403。洛谷当前实现依据公开页面的实际路由、语言及状态配置，并通过真实浏览器配合模拟服务器验证；**尚无任何个人账号的真实提交验收**。首次登录或站点验证必须由用户完成，不承诺无人值守；网页登录成功也不保证后续访问不再被验证。

直接文件提交格式为 `/submit <题号> <文件名>`，默认提交并查询评测，不需要 `--file` 或 `--watch`。相对路径基于项目启动目录，路径含空格时加引号，例如 `/submit P1001 "D:\my code\main.cpp"`。

洛谷使用原站的“提交文件”页面，自动填入源码快照并选择语言。若原站要求本次提交的人机验证，浏览器会保持打开并提示你手动完成；网站继续提交后，程序自动取得回执并查询评测，无需手动抄录记录编号。验证最多等待 5 分钟；关闭窗口、取消或超时会保留状态。只有原站明确返回验证码拒绝后，才允许原生页面携带人工验证结果继续；网络超时或响应不明不会触发重交。验证码、验证结果和会话凭据不写入模型或提交日志。

支持多个别名，例如 `account login luogu --account practice` 与 `submit P1001 .\main.cpp --account practice`。`account list` 列出保存的身份，`account logout luogu` 删除本项目本地绑定，不主动退出其他浏览器。默认语言 `cpp17` 必须唯一匹配站点真实语言选项；歧义时错误会列出选项，用 `--language "完整语言名"` 或 `--language <ID>` 明确选择。

也可先准备快照，检查账号、题号和 SHA256 后再发送：

```powershell
.\start.cmd prepare P1001 --file .\main.cpp
.\start.cmd submit --prepared <local-id> --watch
```

聊天中支持 `/account login luogu`、`/submit P1001 main.cpp`、`/status <local-id>`、`/watch <local-id>`，无需退出交互。自然语言“把刚才生成的代码提交到洛谷 P1001 并查询结果”会先通过 `prepare_submission` 保存快照，再用 `submit_to_oj` 发送一次并等待评测；明确要求提交时不重复询问确认。“准备提交”“不要提交”或询问方法的指令只允许准备快照，不发送源码，每条用户指令最多一次提交尝试。当前使用明确动词句式识别，未识别的表述可改用“请把代码提交到…”或 `/submit`。`get_submission_status` 可查询真实远程结果。外部 cpp 文件使用命令路径；模型文件参数限制在 Agent 工作目录内。

源码读取后统一 CRLF 为 LF，快照和 SHA256 对应实际发送内容。提交前再次核对账号并持久化意图；响应丢失或进程崩溃后没有可靠回执则标为 `unknown`，不会因再次执行同一 local-id 而重交。先检查原站；可用 `attach <local-id> --submission <原站数字编号>` 恢复关联。该操作会核验账号、题号、源码和可获得的语言，无法访问源码或存在差异时拒绝关联。也可在 `prepare` 后手动通过原站提交，再用 `attach` 收录。查询失败保留上次结果；未知状态不冒充终态，Codeforces 的 PRETESTS 不当成最终系统测试 AC。`watch` 默认最多 180 秒，超时只停止等待，可继续查询。

产物存于 `.agent-workspace/submissions/<local-id>/`：`main.cpp` 为实际快照，`request.json` 记录意图、身份、题号、语言与状态，`receipt.json` 保存原站编号/链接，`result.json` 保存最近评测结果，`events/` 保留状态事件。按原站账号设置跨进程提交锁；进程意外退出后，核查原站再执行 `account unlock <oj>`，仍活跃的进程锁不能清除。

完整浏览器会话使用 Windows 当前用户 DPAPI 加密，存于 `%LOCALAPPDATA%\MiniPiAgent\accounts\<工作目录标识>\`，不保存持久化浏览器用户目录，不把 Cookie/密码/CSRF 返回给模型或写入产物。仅支持 Windows 加密存储；同一 Windows 用户下运行的 native 程序仍有宿主权限，DPAPI 不能隔离恶意同用户进程。不要让不可信的本机程序与账号凭据共存运行，隔离运行使用 Docker。

设计依据和边界见 [远程提交方案](docs/oj-submission-plan.md)、[VJudge 调研](docs/vjudge-personal-account-research.md)。

初始版本验证：类型检查通过，全量 76 项测试中 75 项通过、1 项 Docker 集成测试因无环境跳过；包含三站模拟浏览器提交、Windows DPAPI、会话身份检查、源码篡改、重复提交、响应丢失恢复和自然语言提交权限。`install.cmd` 重装与 C++ 编译自检通过。当前使用本机 Chrome 已验证可启动；项目 Chromium 下载曾因网络超时停止，需要时可重试 `install.cmd -Browser`。

2026-12-03 验证码续交修复：新增 9 个浏览器回归场景，覆盖等待人工验证、完成后的续交和回执、超时/关闭/取消、源码或语言改动拦截、响应不明不重试及重复点击；已通过相关测试，并核对洛谷公开前端的文件上传和 C++17 选择。没有使用真实个人账号提交。全量运行中 4 个原有用例曾遇到 Windows 临时目录清理的 `ENOTEMPTY`，这 4 项单独复跑通过。

上传前复核：类型检查通过；使用 `node --test --test-concurrency=1 tests/*.test.ts` 全量执行 85 项测试，84 项通过、1 项 Docker 集成测试因环境条件跳过。

## 固定题集评测与对拍

```powershell
.\start.cmd eval examples/benchmarks/basic.json --runner native --checker tokens
.\start.cmd eval examples/benchmarks/basic.json --runner docker --max-batch-calls 30
```

题集覆盖基础运算、贪心、二分、图和 DP，文件路径相对于题集 JSON。每条题目使用唯一 id 及 file/ref 两者之一。结果存放于 `.agent-workspace/evaluations/<评测编号>/`，逐题保存进度，记录题面获取率、结构化生成率、编译率、样例通过率、调用次数、Token 用量、耗时及各 run-id。分母为 0 的比例为 null，单题失败后继续其余题；默认整批 60 次请求 / 500000 Token 的阈值预算，用 `--max-batch-calls` / `--max-batch-tokens` 调整。所有 Token 阈值在服务端返回 usage 后累计；剩余调用预算会传入下一题。

已用真实 DeepSeek 完成五题评测：5/5 生成、编译并通过各自样例，共 5 次模型请求、8422 Token。这个很小的自建样例集仅验证功能闭环，不能用于估计普遍解题成功率或隐藏测试 AC 率。

可选对拍不需要 API Key：提供一个参考 C++17 程序，在相同 runner 中先执行参考程序，再把其实际输出与候选代码比较。

```powershell
# 内置 sum-pair-v1 生成器只适用于求和题；相同 seed 生成相同输入
.\start.cmd stress <sum-run-id> --reference examples/reference/sum.cpp --cases 30 --seed 42 --runner native --checker tokens
# 其他题型用 JSON 字符串数组提供具体输入
.\start.cmd stress <run-id> --reference .\brute.cpp --inputs .\inputs.json --runner docker --checker tokens
```

对拍默认总时限 5 分钟，输入上限 1000 例 / 2MB；保存输入、种子、参考和候选代码 hash、运行报告及首个反例，输出 `differential_passed` / `differential_failed` / `reference_unavailable`，参考程序运行成功单独标为 `reference_executed`。参考程序也可能有错，对拍通过不等于证明正确。

开发设计及执行记录见 [docs/competitive-agent-plan.md](docs/competitive-agent-plan.md)。

## 结构与行为

```text
src/
  agent.ts              Agent 状态、多轮循环、工具执行、事件、取消
  types.ts              消息、Provider、工具及事件类型
  config.ts             环境变量配置及检查
  providers/deepseek.ts  DeepSeek HTTP 适配（可注入 fetch）
  tools.ts              calculate / get_time / read_file / write_file
  cli.ts                交互、单次任务、JSONL 事件
  index.ts              编程接口导出
examples/offline.ts      无网络的工具调用演示
tests/                  Agent、DeepSeek 协议和文件工具测试
```

每次 `prompt()`：追加用户输入 → 请求模型 → 若有 `tool_calls`，依次验证并执行工具 → 将每个结果通过对应 `tool_call_id` 回传 → 再请求模型，直到得到最终回答。多工具调用按返回顺序执行，工具错误作为 `{ok:false,error}` 返回，让模型有机会修正。工具正常结果为 `{ok:true,result}`。

同一实例保留多轮会话，拒绝并发 `prompt()`；`messages` 返回快照，`reset()` 清空历史。单次任务最多进行 `AGENT_MAX_TURNS` 次模型请求（含最终回答），请求超时由 `DEEPSEEK_TIMEOUT_MS` 控制；不自动重试。失败或取消时不提交本次任务的消息历史，已产生的文件写入等工具副作用不会回滚，重试前应核对。

事件：`agent_start`、`turn_start`、`message_end`（含 usage）、`tool_start`、`tool_end`、`agent_error`、`agent_end`。`subscribe()` 返回取消订阅函数；监听器异常被隔离。JSON 事件可能包含工具内容和模型返回的 `reasoning_content`，请按测试数据管理。

文件工具默认只能访问 `.agent-workspace/`，会检查路径越界及现有符号链接 / junction 越界；写入会覆盖同名文件且要求父目录存在。该路径检查用于本地功能测试，不是操作系统沙箱，不能防御其他进程在检查后并发替换链接。可通过 `AGENT_WORKSPACE` 设置测试目录。内置工具不执行 shell 命令。

## DeepSeek 配置

按 **2026-12-02 查阅的官方文档**配置：

| 环境变量 | 默认值 / 用途 |
| --- | --- |
| `DEEPSEEK_API_KEY` | 必填，仅从 `.env` / 环境变量读取 |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com`；兼容末尾 `/v1`，不要填写完整 completions 路径 |
| `DEEPSEEK_MODEL` | `deepseek-flash`；也可配置官方支持的 `deepseek-v4-pro` |
| `DEEPSEEK_THINKING` | `disabled`；改为 `enabled` 开启思考 |
| `DEEPSEEK_REASONING_EFFORT` | `high`；可选 `low` / `high` / `max`，仅思考开启时发送 |
| `DEEPSEEK_MAX_TOKENS` | `4096`，思考模式可按需要提高 |
| `DEEPSEEK_TIMEOUT_MS` | `120000`，每次 HTTP 请求超时 |
| `AGENT_MAX_TURNS` | `10`，单次任务最大模型请求数 |
| `AGENT_WORKSPACE` | `.agent-workspace`，文件工具根目录 |
| `AGENT_LOG_DIR` | `logs/llm`，每次模型请求的 JSON 日志目录 |
| `AGENT_RUNNER` | `auto`，可设置 docker；native 应显式选择，仅供本机开发 |
| `AGENT_CPP_COMPILER` | `g++`，可填写完整编译器路径 |
| `AGENT_DOCKER_IMAGE` | `gcc:14`，也可填预先准备好的镜像 digest |

请求为 `POST /chat/completions`，使用 `Authorization: Bearer <key>`、`messages`、`tools` 和 `stream:false`。框架显式设置 `thinking`，默认关闭以方便基础功能测试；不发送会干扰思考模式的采样配置。保留并回传历史 assistant 消息中的 `reasoning_content`，满足携带 tools 时的官方要求。HTTP 错误报告状态码，响应截断及异常 finish_reason 会明确报错。

官方参考：[首次调用](https://api-docs.deepseek.com/)、[工具调用](https://api-docs.deepseek.com/guides/tool_calls/)、[思考模式](https://api-docs.deepseek.com/guides/thinking_mode/)。模型名称可随服务变化，通过环境变量调整即可。

### 连接问题

如果出现 `ECONNRESET`，表示网络 / TLS 连接被重置，检查网络或代理后重试；`ENOTFOUND` 表示域名解析失败，`ECONNREFUSED` 表示连接被拒绝。程序会显示具体原因，不再只显示 `fetch failed`。

`HTTP 401` 表示请求已收到服务器响应，但 API Key 认证失败。检查 `.env` 中的 `DEEPSEEK_API_KEY` 是否为 DeepSeek 开放平台创建的有效 Key，保存后退出程序并重新运行 `.\start.cmd`。Node.js 加载 `.env` 时已有的同名环境变量优先；如果修改 `.env` 后仍然使用旧值，可在当前 PowerShell 执行 `Remove-Item Env:DEEPSEEK_API_KEY -ErrorAction SilentlyContinue` 后重新启动。

## 模型调用日志

默认自动保存到 **`D:\Agnet\logs\llm\`**（从本项目启动时）。每次真实 HTTP 模型请求对应一个独立的、格式化的 UTF-8 JSON 文件；一次用户任务包含多次工具循环时，会生成多个文件。文件名为 UTC 时间戳加 UUID，例如 `2026-12-02T08-30-00-000Z_<uuid>.json`，不会覆盖历史记录。对话内容使用原文保存。

记录包含：

- `model`：请求使用的模型；服务端返回的模型信息在 `response.body.model`。
- `prompt`：实际发送的完整消息数组，包含系统提示、历史对话和工具结果。
- `request`：请求地址、完整 JSON 请求体（含工具定义和思考参数），不包含认证请求头。
- `response`：HTTP 状态码和完整返回体，包含回答、思考内容、工具调用和 Token 用量；非 JSON 返回保留文本。
- `status`、`error`：成功或失败，以及失败原因。网络错误、HTTP 错误、取消和超时同样记录。
- `id`、`startedAt`、`finishedAt`、`durationMs`：请求标识、起止 UTC 时间和耗时。

请求发出前先保存 `pending` 记录，完成后更新为 `success` / `error`；进程被强制终止时可能保留 `pending`。如果日志目录不可写，请求不会发出，并提示修复目录权限；若完成后的日志更新失败，会保留初始记录并在终端提示文件位置。

日志过滤认证字段及当前 API Key，默认目录已加入 `.gitignore`。在 `.env` 添加 `AGENT_LOG_DIR=logs/llm` 可更换目录；相对路径基于进程工作目录。已有 `.env` 无需补充此项即可启用默认日志。SDK 通过 `DeepSeekProvider` 调用时也默认记录，可在隔离测试中显式设置 `logDir: null`；纯离线假模型示例不产生 HTTP 日志。

查看最新一条日志：

```powershell
Get-ChildItem .\logs\llm\*.json | Sort-Object LastWriteTime -Descending | Select-Object -First 1 | Get-Content -Raw -Encoding UTF8
```

## 编程使用及添加工具

创建 `examples/custom.ts`：

```typescript
import { Agent, DeepSeekProvider, defineTool, loadConfig } from "../src/index.ts";

const echo = defineTool({
  name: "echo",
  description: "返回输入文本，用于工具调用测试",
  parameters: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
    additionalProperties: false,
  },
  parse(input: unknown) {
    if (!input || typeof input !== "object" || !("text" in input) || typeof input.text !== "string") {
      throw new Error("text 必须是字符串");
    }
    return { text: input.text };
  },
  async execute(args, { signal }) {
    signal.throwIfAborted();
    return args.text;
  },
});

const config = loadConfig();
const agent = new Agent({
  provider: new DeepSeekProvider(config.provider),
  tools: [echo],
  maxTurns: config.maxTurns,
  systemPrompt: "你是测试助手，按照用户要求调用工具。",
});
const unsubscribe = agent.subscribe(event => console.log(event));
const result = await agent.prompt("调用 echo 返回 hello");
console.log(result.content);
unsubscribe();
```

运行 `node --env-file-if-exists=.env examples/custom.ts`。`parameters` 提供给模型，`parse()` 负责实际运行时校验，不能只依赖模型遵循 schema。工具结果应可 JSON 序列化，`execute()` 接收的取消信号应传给内部 I/O；自定义工具若忽略 signal，取消要等该工具返回后才生效。也可以调用 `agent.prompt(text, {signal})` 或 `agent.abort()`。

要测试其他模型、故障或固定响应，实现 `ModelProvider.complete()` 即可替换 DeepSeek。默认测试覆盖协议序列、上下文、工具错误恢复、取消、超时及文件边界；真实联网调用需要自行提供 API Key。当前不包含会话持久化、MCP、技能加载、上下文压缩或 Pi 完整 TUI，便于逐项添加功能。
