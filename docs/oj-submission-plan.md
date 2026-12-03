# OJ 账号绑定、源码提交与评测查询方案

日期：2026-12-02。个人账号绑定、源码快照提交和状态查询已实现，已完成 Windows DPAPI 与真实浏览器配合模拟 OJ 的验证；尚未使用任何个人账号向真实 OJ 提交代码验收。

2026-12-03 更新：洛谷提交改用原站文件上传与原生提交交互。收到明确的验证码拒绝后保持浏览器，等待用户手动验证，再由原生页面继续；自动保存回执并接入查询。浏览器请求核对题号、源码和语言，网络响应不明不重试，验证码结果不进入日志。真实账号的验证码完成及最终评测尚待用户验收。

实现位于 `src/competitive/remote/`：Windows 凭据存储、浏览器会话、三站适配、提交意图与回执、状态查询及 CLI。账号登录由用户在官方页面完成；会话加密保存于工作目录外。自然语言工具提供 prepare/submit/status，仅用户本轮明确要求提交时允许发送，且每轮最多一次；直接命令也可提交。当前实现的状态事件保存在 `events/` 独立 JSON 文件，未使用下文设计示例的 events.jsonl。洛谷开放平台 provider、密码自动登录、有界自动重交和完整远端编译诊断反馈未实现，不影响个人网页登录提交的首阶段接口。

用户已明确优先使用个人账号登录提交。补充调研见 [VJudge 个人账号绑定与提交](vjudge-personal-account-research.md)：借鉴其会话绑定、账号可用性检查及原站记录关联；第一阶段由本机直接访问原 OJ，不依赖 VJudge 中转。VJudge 的“归档”是收录已在原站提交的记录，与发送源码的“个人账号提交”分开，开发和验收时不能混用。

## 结论与平台差异

可以接入现有 TypeScript 框架。账号会话、源码提交、评测记录查询作为独立的远程评测层，复用题号解析、run-id、源码保存及调用事件。模型生成与本地执行不必重写。

| 方式 | 账号/凭据 | 提交和查询 | 当前证据与边界 |
| --- | --- | --- | --- |
| 洛谷主站个人账号 | 人工网页登录后保留独立浏览器会话 | 使用真实提交页面/表单，抓取提交记录 ID，查询该 ID | 官方说明提交需要登录；本次未登录访问记录列表返回 401。登录后的字段与行为需绑定后验证，不预设内部接口长期稳定 |
| 洛谷开放平台 | 单独申请的 OpenApp Token | 官方 API，异步 requestId，可推送及查询结果 | 官方文档提供接入、鉴权和异步结果机制；不是个人登录 Cookie，不承诺记录计入个人账号或覆盖全部题库，需要确认接入资格/题目权限 |
| AtCoder | 人工登录并持久化独立浏览器会话 | 提交表单、自己的提交列表、具体提交详情 | 本次访问官方提交页重定向到登录页，登录表单包含 csrf_token。登录后仍需实测题目/语言选择与提交结果关联 |
| Codeforces | 个人网页登录态；公开状态查询可不绑定 | 网页提交，公开状态优先官方 user.status / contest.status | 官方 API 提供提交查询与 verdict 等字段，公开方法列表无源码提交端点；API Key 不是网页提交登录态。当前机器访问题面有 403，登录不保证解决 |

开发优先级：先做洛谷个人账号单次提交+查询（符合用户已明确的个人账号优先要求），再接 AtCoder，最后接 Codeforces；洛谷开放平台独立作为可选 provider，获得资格和 token 后再联调。

## 账号绑定

1. `account login <oj>` 打开本项目独立浏览器上下文，用户在官方页面输入账号密码并完成验证码/二次认证。
2. 应用从已登录页面读取账号公开标识，确认当前身份后保存绑定信息。
3. `account status` 检查登录态是否有效；`account logout` 清除本项目绑定及会话，不修改其他浏览器的账号。
4. 浏览器会话在本地保存；敏感 Cookie/Token 使用 Windows 凭据管理器或 DPAPI 保护，元信息只保存 accountId、OJ、handle、最后检查时间。不要求用户在聊天中发送密码，不把凭据放入模型 prompt、API 日志、工具返回或运行目录。

适配器分别声明登录、账号检查、源码提交、状态查询和已有记录收录能力；账号健康状态与当前会话可用状态分开管理。会话导入可作为后续补充，不能预设只复制少数 Cookie 就支持全部 OJ。浏览器持久化配置目录本身也包含敏感会话材料，不能只加密导出 JSON 而忽略其他副本。

人工登录是首次绑定与登录态失效时的操作，不是每次提交都重新输入密码。验证码/二次认证由用户完成，程序记录 `needs_login` / `needs_verification`，不盲目重试或绕过。

个人账号建议先用 Playwright 的浏览器上下文处理网页会话。能由官方 API 完成的查询优先 API；站点内部接口只作为经实测的适配器实现细节，不能在未经登录验证时写死字段和认证流程。

`install.cmd` 后续可安装 Playwright 和项目内 Chromium（例如 `.tools/browsers`），不把工具环境和用户凭据混入同一个可复制目录。使用账号前再次校验绑定的实际用户名。Native runner 是同用户本机进程，没有宿主文件隔离，不能承诺凭据对生成程序不可见；敏感账号和自动运行同时使用时应采用隔离 runner。

## 从本地 cpp 提交

支持两种输入，最终都转换为不可变的源码快照：

- 从已生成的 `run-id` 读取 `main.cpp` 和对应 `problem.json`。
- 用户显式指定本地 `.cpp` 路径及 OJ 题号（不要求重新调用模型生成）。

先读取完整源码、限制文件大小、计算 SHA256，再记录实际账号、题目、语言、源码 hash、文件位置；提交的内容始终是该快照。不能在确认/登记后重新读取已发生变化的文件，也不能把 Markdown 题解作为源码提交。

语言选择按 OJ 页面或官方 API 当前的语言列表解析；不把本地 C++17 和各站 languageId 简单写死映射。需要显示实际选择的编译器/标准；站点不提供相应语言时明确报错。

用户明确的“提交这份文件到某题”触发一次提交；“生成代码”“本地运行”“修复”不隐式触发远程提交。先保留单次提交语义，批量或自动重交属于后续显式选项。

## 提交回执与防重复

本地状态机：

```text
prepared → submitting → submitted → queued / judging → judged
                      ↘ unknown
           ↘ rejected / needs_login / needs_verification
```

- 提交前持久化 intentId、账号、题目、语言、源码 hash、提交时间和站点提交前已知记录；提交锁以账号隔离。
- 成功必须取得 submissionId / requestId 或经核对的记录 URL，不能把 HTTP 200 或页面跳转本身当作成功。
- 优先使用本次响应/跳转中的 ID。必须从列表关联时比较账号、题号、语言、提交窗口及可访问的源码 hash；多条候选无法区分则 `unknown`，不能直接取“最新一条”。
- 网络超时可能发生在服务器已接受提交之后，因此提交 POST 不自动重试；先检查记录。没有证据时保持 unknown，避免制造重复提交。
- 同一个源码 hash 的再次提交需要显式新操作，不把内容重复直接等同于同一次提交，因为用户也可能有意重交。

## 评测状态查询

统一记录保留 `rawVerdict` 与标准化状态，建议字段：

```ts
interface RemoteSubmission {
  localId: string;
  accountId: string;
  problemKey: string;
  sourceHash: string;
  languageId: string;
  submissionId?: string;
  recordUrl?: string;
  state: "prepared" | "submitting" | "submitted" | "judging" | "judged" |
    "unknown" | "rejected" | "needs_login" | "needs_verification";
  rawVerdict?: string;
  verdict?: "AC" | "WA" | "CE" | "RE" | "TLE" | "MLE" | "PARTIAL" | "OTHER";
  score?: number;
  maxScore?: number;
  timeMs?: number;
  memoryBytes?: number;
  testset?: string;
  terminal?: boolean;
}
```

Codeforces 的 OK、TESTING、SUBMITTED 或缺失 verdict 分别处理，同时保留 testset（PRETESTS/TESTS 等）和比赛阶段。通过预测试不能说成系统测试最终 AC；需要支持重新评测后更新结果。洛谷部分分不能只按“非 0”映射 AC；没有完整数据时保留 rawVerdict，未识别状态不能默认判终态。

单次 `status` 查询与 `watch` 持续等待分离。建议 3 秒起步、逐步退避至 10 秒，处理 429 与 Retry-After，并跨所有 Codeforces 查询统一遵守官方每两秒最多一次限制。watch 达到总时限只停止等待，不修改服务器评测结果、不取消已提交记录；下次可用同一 ID 继续查询。

查询返回的编译诊断可以传给模型修复，但不假设网站会提供隐藏测试输入。保存新候选后先本地测试；是否再次远程提交由用户指令或明确设置的有界自动重交策略决定。

## 对接当前架构

新增建议目录：

```text
src/competitive/remote/
  types.ts              账号、提交请求、回执、状态
  account-store.ts      非敏感元信息
  credential-store.ts   OS 凭据保护
  browser-session.ts    独立登录上下文
  submission-store.ts   意图、源码快照、事件、去重锁
  service.ts            提交/状态/watch 编排
  providers/
    luogu-web.ts
    luogu-open.ts
    atcoder.ts
    codeforces.ts
```

现有 `src/competitive/cli.ts` 新增账号/submit/status 命令；`chat.ts` 新增 prepare/submit/status 工具，浏览器或 credential-store 负责认证，LLM 只接收脱敏回执。远程记录挂到 run-id，直接文件提交则创建独立 localId。

产物存放示例：

```text
.agent-workspace/submissions/<local-id>/
  request.json          账号 ID、题号、语言、源码 hash、intentId
  main.cpp              实际提交的不可变快照
  receipt.json          官方 ID、记录 URL、提交时间
  events.jsonl          状态变化与查询时间，不保存认证信息
  result.json           最近一次真实评测结果
```

账号密钥不可放在这个目录，因为当前文件工具可以读取工作目录。

## 计划中的命令与交互

当前可使用的接口（详细参数见 README）：

```powershell
.\start.cmd account login luogu
.\start.cmd account status luogu
.\start.cmd account logout luogu
.\start.cmd submit P1048 .\main.cpp
.\start.cmd submit --run <run-id> --account personal --watch
.\start.cmd status <local-submission-id>
.\start.cmd watch <local-submission-id>
```

聊天支持“把刚才生成的代码提交到洛谷 P1048，查询评测结果”，应先核对当前账号、题目和候选，提交一次并持久化 ID，然后在当前任务持续查询到终态/超时/用户取消。不创建定时任务来等待一次评测。

## 验收与边界

离线测试：失效会话、验证码提示、语言列表变更、403/429、提交成功但响应丢失、记录关联歧义、两次同时提交、排队/评测/部分分/终态映射、重评测变化，以及 Cookie/Token 不进入模型日志。真实验收需要用户在官方页面完成绑定，并明确指定一道练习题和实际 cpp 文件进行一次提交，核对账号上的 record URL 与源码。

当前尚不能承诺三站都无人值守稳定登录；AtCoder 提交页本次确认需要登录，洛谷记录页本次返回未登录 401，Codeforces 当前环境仍有站点 403。这些属于实测联调条件，不通过捏造提交编号或本地样例状态代替远程评测。

## 一手来源

- Codeforces 公开查询方法及接口列表：https://codeforces.com/apiHelp/methods#user.status
- Codeforces Submission 字段（verdict、testset、time、memory）：https://codeforces.com/apiHelp/objects#Submission
- Codeforces API 调用限制：https://codeforces.com/apiHelp
- AtCoder 官方提交入口（未登录时跳转到登录页）：https://atcoder.jp/contests/abc100/submit
- 洛谷提交评测说明：https://help.luogu.com.cn/manual/luogu/problem/
- 洛谷帮助中心对开放平台的官方链接：https://help.luogu.com.cn/
- 洛谷开放平台：https://docs.lgapi.cn/open
- 洛谷开放平台端点：https://docs.lgapi.cn/open/api/endpoint
- OpenApp Token 鉴权：https://docs.lgapi.cn/open/api/auth
- 异步 requestId、查询与推送：https://docs.lgapi.cn/open/api/async-result

资料核查日：2026-12-02。需要在获得登录态或官方接入资格后继续验证实际提交流程；本方案不假定开放平台请求会增加主站个人做题记录。
