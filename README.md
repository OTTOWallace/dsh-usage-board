# dsh-usage-board

[中文](#中文) · [English](#english)

---

# 中文

DeepSeek Harness 的用量看板：把**你在 DSH 里添加过的每一个模型**，和你安装这个插件之后它实际烧掉的 token、调用次数，老老实实记下来——并且和厂商官网报的用量严格分开。

![本地模型用量（中文界面）](docs/local-models.zh.png)

![官网 API 用量（中文界面）](docs/api-billing.zh.png)

## 两个互不混算的面板

| 面板 | 数字从哪来 | 你能看到什么 |
| --- | --- | --- |
| **本地模型** | DSH 自己的 `llm/stream` 事件 | DSH 里注册的全部模型（含从未调用过的），各自安装以来的 token / 次数 / 缓存读 |
| **官网用量** | 用你的账号去读厂商日志与账单 | 老张平台 · 阿里云百炼 · DeepSeek 官网，各自独立加载、独立报错 |

两边永远不混。打开「本地模型」**不发任何网络请求**；打开「官网用量」也不会动本地计数。

> 也可以直接在 DSH 会话里让 AI 帮你增删或切换 API 提供商：它会改好凭据与配置，回到面板刷新一下，就能看到对应渠道的用量。

## 有哪些东西

- **从装上那一刻开始算**：本地统计以 `firstSeenAt` 为起点，默认不再回放历史会话，数字不会掺进安装前的数据。
- **没调用过的模型也有位置**：模型清单取自 DSH 的模型服务，闲置模型照样占一行，收在「展开 N 个未调用模型」后面。
- **被删掉的模型不丢历史**：标成「已移除」，不会因为模型从配置里消失就让总数对不上。
- **每个模型一条流向**：请求 → 模型的桑基图，渐变流带、Top3 按占比调速的光脉冲、悬停卡片、点击锁定。流向图支持三种口径切换（使用量 / Token 用量 / 调用次数），与老张后台一致；不支持的口径按平台自动收敛。
- **账单里没落到模型的金额不丢**：阿里云「使用量」口径下会多出一行「未归类金额」，让流向图总额跟账单总额对得上，不再是图注里一句「含未归类金额」。
- **Token / 次数一键换口径**：官网面板工具栏的「按 Token / 按次数」同时切换按天柱状图与模型明细（排序、占比、高亮列），老张平台两侧都有数；阿里云与 DeepSeek 没有次数，开关自动隐藏。
- **按天柱状图、小时分布、明细表**，可在 Token / 次数之间切换，支持 7/30/90 天与自定义起止日期。
- **空图也要说清原因**：某个口径在当前区间没有可画的数据时，卡片写的是口径说明（例如阿里云账单只按计量单位计费、没有 Token 明细），而不是一句通用的「还没有数据」。
- **深浅色两套配色**：图表颜色从宿主主题（`ctx.theme`）取，容器只用 `--dsw-alias-*` 令牌。
- **采集完整性摘要**：卡片上直接写「共 12 · 2 个未调用 · 3 次未上报」，把「用得少」和「厂商没报 usage」分开。
- **按区间导出 CSV**：「导出 CSV」按钮跟随当前日期范围导出逐条记录（时间、模型、输入/输出/缓存、耗时、错误），默认不含会话标识。
- **本机 vs 平台对账**：官网面板底部并排列出本机采集与平台数据，附口径说明（平台含其他客户端、阿里云只含计费量）。

## 兼容性

| DSH 版本 | 状态 | 验证内容 |
|---|---|---|
| `0.2.2-rc.5` | ✅ 已验证 | 四面板、四接口、CSV、对账 |
| `0.3.0-rc.1` | ✅ 已验证（2026-12-14） | 同上，另含模型调用与 `llm/stream` 采集 |

- 本插件对 0.3 的破坏性变更（Cordis 4.0、Session 接口拆分、工具注册表、前端产物加载）**无需改代码**：只依赖 `ctx.llm.listModels`、`ctx.on('llm/stream')`、`slots` 与 `locale`，这些在 0.3 中语义未变。
- 0.3 起 Web 默认启用 launch token（`/?token=…` 换 cookie），**这不影响看板本身**；如果你想继续免 token 直接打开面板，需要配套的 authless 类插件（0.2 的 `dsh-authless@0.1.2` 在 0.3 失效，要换新实现）。
- 用量数据仍然只写 `$DSH_HOME/usage-board/records.jsonl`，跨版本升级不丢历史。

## 安装

```bash
git clone https://github.com/OTTOWallace/dsh-usage-board.git
cd dsh-usage-board

dsh plugin add /绝对路径/dsh-usage-board
```

或者在 DSH 里：**插件 → 添加插件 → 本地目录**，选中这个文件夹。左侧栏会出现两个入口：**本地模型** 和 **官网用量**。

## 数据来源

| 来源 | 接口 | 需要什么 |
| --- | --- | --- |
| 本机 | `ctx.on('llm/stream')` → `$DSH_HOME/usage-board/records.jsonl` | 无 |
| 老张平台 | `POST /api/user/login`，再翻页读 `/api/log/self` | 一个老张账号 |
| 阿里云百炼 | BSS `DescribeInstanceBill`（`ProductCode=sfm`） | 阿里云 AccessKey |
| DeepSeek 官网 | 余额走 `api.deepseek.com/user/balance`；按天用量走平台私有接口 | 余额用 API Key；用量需要在 DSH 里登录平台账号 |

### 凭据放在哪

- 老张账号：`$DSH_HOME/usage-board/account.json`（600），或环境变量 `LAOZHANG_ACCOUNT_USERNAME` / `LAOZHANG_ACCOUNT_PASSWORD`。
- 老张个人访问令牌（推荐）：环境变量 `LAOZHANG_ACCESS_TOKEN`（`nap_` 开头，需 `usage:read`）。有它时插件不再调 `/api/user/login`，因此不受「登录设备数上限」影响。
- 阿里云：`~/.aliyun/config.json`（`ALIYUN_PROFILE`），或 `ALIBABA_CLOUD_ACCESS_KEY_ID` / `_SECRET`。
- DeepSeek：`DEEPSEEK_API_KEY`，或 `DEEPSEEK_API_KEY_FILE` 指向的 DSH 凭据文件；平台用量复用你在 DSH 里的登录态。

这些内容不会写进仓库，也不会发到上面四个厂商之外的任何地方。

## 说明与限制

- **本地计数从安装开始**：「重新导入历史」只补全量聚合，不进本地面板。
- **阿里云账单是 T+1 的计费数据**：免费额度内的调用显示 0，面板会写明，而不是猜一个数。
- **DeepSeek 没有公开的用量 API**：API Key 只能读余额。按天用量来自 `platform.deepseek.com` 的网页私有接口，属非官方接口、随时可能变更。插件对它做防御式解析——认不出结构就退回「只显示余额」并明说，绝不编造 0。在 DSH 里登录 DeepSeek 账号后自动启用；没登录就只有余额。
- **老张日志接口每页只返回 10 条**，登录还有频率限制。插件并发翻页、缓存 5 分钟，登录失败后冷却约 26 秒。

### 已知限制

- 本地面板的「最近调用」取自全局最近 120 条，不随日期筛选变化。
- 老张的日志接口按"最近优先"翻页，翻页期间刚好有新调用写入时，可能有两页交界处的一条记录被重复计入；已按日志 ID 去重，但极端情况下仍可能少一条。
- 阿里云账单接口单次最多取 62 天，选 90 天时会显示实际覆盖天数。
- 老张的日期边界按服务器本地时区解析（本机是 Asia/Shanghai）；若把宿主迁到 UTC 容器，首尾两天可能偏移。
- 上游错误信息会截断到 200 字后记录或回显，可能包含接口地址，但不包含任何密钥。
- `/api/usage-board/*` 不额外鉴权，安全性依赖宿主只监听本机（默认）或前置网关鉴权。

## 隐私

- 运行数据全部留在 `$DSH_HOME/usage-board/`。
- 平台 token 只在宿主进程内、为那一次请求使用：不落盘、不缓存、不转发给浏览器、不写日志。
- `records.jsonl`、`account.json`、`state.json` 都在 `.gitignore` 里。

## 作者

这个插件由五个 AI 模型一起设计、互相评审、共同实现：

- **GPT-6.2 Astra**（OpenAI）—— 架构、布局与交互评审
- **Claude Opus 5.5**（Anthropic）—— 材质层次、信息架构、失败状态
- **Gemini 4 Carbon**（Google）—— 防御式解析、数据源策略、视觉细节
- **DeepSeek**（运行在 DeepSeek Harness 里）—— 实现、集成与测试
- **Qwen4-Max**（阿里云通义千问）—— 第五轮评审：死代码定位、小时分布可见性、表格列错位

它们吵过、分歧过，最后收敛成这份代码。

## 提交信息

本仓库的提交说明尽量中英双语：一行标题概括改动，正文分中文与 English 两段，谁都能读懂这次改了什么。

## 许可证

MIT —— 谁都可以拿去用、改、再分发。见 [LICENSE](LICENSE)。

---

# English

A usage board for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): **every model you added to DSH**, with the tokens and calls it has actually burned since you installed the plugin — kept strictly separate from what the vendor's own API says you used.

> The screenshots in the Chinese section above show the running plugin; the UI follows the DSH locale, so an English DSH renders the same panels in English.

## Two independent panels

| Panel | Where the numbers come from | What you get |
| --- | --- | --- |
| **Local models** | DSH's own `llm/stream` events | Every model registered in DSH (including ones you never called), with tokens / calls / cache reads since install |
| **API billing** | Vendor logs and bills, fetched with your account | Laozhang platform · Aliyun Bailian · DeepSeek official — each loads on its own and fails on its own |

The two never mix. Opening *Local models* makes **no network request**; opening *API billing* never touches the local counters.

> You can also ask the agent inside a DSH session to add, remove or switch API providers for you — it will update the credentials and configuration, and one refresh shows that provider's usage.

## Highlights

- **Counts from the moment you install it.** Local stats start at `firstSeenAt`; historical session replay is off by default, so the numbers mean what they say.
- **Shows models you never called.** The registry comes from the DSH model service, so idle models still get a row (collapsed behind “Show N never-called models”).
- **Removed models keep their history.** A model deleted from DSH shows as *Removed* instead of vanishing and breaking your totals.
- **Flow chart per model.** A request-to-model Sankey with gradient ribbons, animated pulses on the top three flows, hover cards and click-to-pin. The chart switches between three measures (usage / tokens / calls) like the Laozhang console, falling back to what each provider actually supports.
- **Daily bars, hourly split, per-day tables**, all switchable between tokens and call counts, 7/30/90 days, or a custom date range.
- **Dark-mode palette.** Chart colours come from a light and a dark set, picked from the host theme (`ctx.theme`), never hardcoded into containers.
- **Collection completeness.** The card reads "of 12 · 2 never called · 3 unreported", separating a quiet model from one whose usage the provider never reported.
- **CSV export per range.** The *Export CSV* button follows the current date range and writes one row per call (time, model, input/output/cache, latency, error), without session identifiers by default.
- **Local vs platform reconciliation.** The billing panel ends with a side-by-side of local capture and platform numbers, with the caveats that matter (platform includes other clients; Aliyun counts billable usage only).

## Compatibility

| DSH version | Status | Verified |
|---|---|---|
| `0.2.2-rc.5` | ✅ | four panels, four endpoints, CSV, reconciliation |
| `0.3.0-rc.1` | ✅ verified 2026-12-14 | same, plus model calls and `llm/stream` capture |

- No code change was needed for 0.3's breaking changes (Cordis 4.0, Session split, tool registry, front-end artifact loading): the plugin only relies on `ctx.llm.listModels`, `ctx.on('llm/stream')`, `slots` and `locale`, whose semantics are unchanged.
- DSH 0.3 enables a launch token by default (`/?token=…` → cookie). That does not affect the board; if you want a token-free entry point you need an authless-style plugin built for 0.3 (`dsh-authless@0.1.2` no longer works there).
- Usage is still written only to `$DSH_HOME/usage-board/records.jsonl`, so upgrading keeps the history.

## Install

```bash
git clone https://github.com/OTTOWallace/dsh-usage-board.git
cd dsh-usage-board

dsh plugin add /absolute/path/to/dsh-usage-board
```

Or, inside DSH: **Plugins → Add plugin → local directory**, then pick the folder. Two new entries show up in the left sidebar: **Local models** and **API billing**.

## Data sources

| Source | Endpoint | Needs |
| --- | --- | --- |
| Local | `ctx.on('llm/stream')` → `$DSH_HOME/usage-board/records.jsonl` | nothing |
| Laozhang | `POST /api/user/login`, then `/api/log/self` (paged) | a Laozhang account |
| Aliyun Bailian | BSS `DescribeInstanceBill` (`ProductCode=sfm`) | an Aliyun AccessKey |
| DeepSeek | `api.deepseek.com/user/balance` for balance; platform private usage endpoints for daily usage | an API key for balance, a signed-in DSH account for usage |

### Where credentials live

- Laozhang account: `$DSH_HOME/usage-board/account.json` (mode 600), or `LAOZHANG_ACCOUNT_USERNAME` / `LAOZHANG_ACCOUNT_PASSWORD`.
- Laozhang personal access token (recommended): `LAOZHANG_ACCESS_TOKEN` (`nap_…`, needs `usage:read`). When set, the plugin skips `/api/user/login`, so the per-account device-sign-in limit no longer applies.
- Aliyun: `~/.aliyun/config.json` (`ALIYUN_PROFILE`), or `ALIBABA_CLOUD_ACCESS_KEY_ID` / `_SECRET`.
- DeepSeek: `DEEPSEEK_API_KEY` or the DSH credentials file that `DEEPSEEK_API_KEY_FILE` points at; platform usage uses the account you signed in with in DSH.

Nothing is ever written into the repository, and nothing is sent anywhere except the vendor endpoints above.

## Notes and limits

- **Local counts start at install time.** “Re-import history” only feeds the legacy aggregate, never the local panel.
- **Aliyun bills are T+1 and billing-only.** Calls made inside the free tier show as 0; the panel says so instead of guessing.
- **DeepSeek has no public usage API.** Balance is the only thing an API key can read. Daily usage comes from `platform.deepseek.com`'s private web endpoints, which are unofficial and may change at any time. This plugin parses them defensively: if the shape is unrecognised it falls back to balance only and says so — it never invents zeros. Sign in to DeepSeek inside DSH to enable it; without a sign-in the panel shows balance only.
- **Laozhang's log endpoint returns 10 rows per page** and rate-limits logins. The plugin pages concurrently, caches for 5 minutes, and backs off for ~26 s after a failed login.

### Known limits

- The local panel's *Recent calls* list is the global latest 120 records and does not follow the date filter.
- Laozhang's log is paged newest-first; a call that lands between two pages while paging may be counted twice. Entries are de-duplicated by log id, but an edge case can still drop one.
- The Aliyun billing API caps a query at 62 days; picking 90 days shows the actual covered range.
- Laozhang date boundaries are resolved in the host's local timezone (Asia/Shanghai here); a UTC container may shift the first and last day.
- Upstream error text is truncated to 200 characters before being stored or returned; it may contain an endpoint URL but never a credential.
- `/api/usage-board/*` adds no authentication of its own: safety relies on the host binding to loopback (the default) or a gateway in front of it.

## Privacy

- All runtime data stays under `$DSH_HOME/usage-board/`.
- The platform token is used only inside the Host process for the request that needs it: not persisted, not cached, not forwarded to the browser, not logged.
- `records.jsonl`, `account.json` and `state.json` are git-ignored.

## Authors

This plugin was designed, reviewed and implemented by five AI models working together:

- **GPT-6.2 Astra** (OpenAI) — architecture, layout and interaction review
- **Claude Opus 5.5** (Anthropic) — material layering, information architecture, failure states
- **Gemini 4 Carbon** (Google) — defensive parsing, data-source strategy, visual refinements
- **DeepSeek** (running inside DeepSeek Harness) — implementation, integration and testing
- **Qwen4-Max** (Alibaba Cloud Qwen) — fifth-round review: dead code, hourly visibility, table column drift

They argued, disagreed, and converged; the commit history is the result of that.

## Commit messages

Commits are written in both Chinese and English: a one-line subject, then a Chinese paragraph and an English one, so either audience can follow what changed.

## License

MIT — free for anyone to use, modify and redistribute. See [LICENSE](LICENSE).
