# dsh-usage-board

DeepSeek Harness 的用量看板：把**你在 DSH 里添加过的每一个模型**，和你安装这个插件之后它实际烧掉的 token、调用次数，老老实实记下来——并且和厂商官网报的用量严格分开。

![本地模型用量](docs/local-models.png)

![官网 API 用量](docs/api-billing.png)

## 两个互不混算的面板

| 面板 | 数字从哪来 | 你能看到什么 |
| --- | --- | --- |
| **本地模型** | DSH 自己的 `llm/stream` 事件 | DSH 里注册的全部模型（含从未调用过的），各自安装以来的 token / 次数 / 缓存读 |
| **官网用量** | 用你的账号去读厂商日志与账单 | 老张平台 · 阿里云百炼 · DeepSeek 官网，各自独立加载、独立报错 |

两边永远不混。打开「本地模型」**不发任何网络请求**；打开「官网用量」也不会动本地计数。

## 有哪些东西

- **从装上那一刻开始算**：本地统计以 `firstSeenAt` 为起点，默认不再回放历史会话，数字不会掺进安装前的数据。
- **没调用过的模型也有位置**：模型清单取自 DSH 的模型服务，闲置模型照样占一行，收在「展开 N 个未调用模型」后面。
- **被删掉的模型不丢历史**：标成「已移除」，不会因为模型从配置里消失就让总数对不上。
- **每个模型一条流向**：请求 → 模型的桑基图，渐变流带、Top3 按占比调速的光脉冲、悬停卡片、点击锁定。
- **按天柱状图、小时分布、明细表**，可在 Token / 次数之间切换，支持 7/30/90 天与自定义起止日期。
- **深浅色两套配色**：图表颜色从宿主主题（`ctx.theme`）取，容器只用 `--dsw-alias-*` 令牌。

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
- 阿里云：`~/.aliyun/config.json`（`ALIYUN_PROFILE`），或 `ALIBABA_CLOUD_ACCESS_KEY_ID` / `_SECRET`。
- DeepSeek：`DEEPSEEK_API_KEY`，或 `DEEPSEEK_API_KEY_FILE` 指向的 DSH 凭据文件；平台用量复用你在 DSH 里的登录态。

这些内容不会写进仓库，也不会发到上面四个厂商之外的任何地方。

## 说明与限制

- **本地计数从安装开始**：「重新导入历史」只补全量聚合，不进本地面板。
- **阿里云账单是 T+1 的计费数据**：免费额度内的调用显示 0，面板会写明，而不是猜一个数。
- **DeepSeek 没有公开的用量 API**：API Key 只能读余额。按天用量来自 `platform.deepseek.com` 的网页私有接口，属非官方接口、随时可能变更。插件对它做防御式解析——认不出结构就退回「只显示余额」并明说，绝不编造 0。在 DSH 里登录 DeepSeek 账号后自动启用；没登录就只有余额。
- **老张日志接口每页只返回 10 条**，登录还有频率限制。插件并发翻页、缓存 5 分钟，登录失败后冷却约 26 秒。

## 隐私

- 运行数据全部留在 `$DSH_HOME/usage-board/`。
- 平台 token 只在宿主进程内、为那一次请求使用：不落盘、不缓存、不转发给浏览器、不写日志。
- `records.jsonl`、`account.json`、`state.json` 都在 `.gitignore` 里。

## 作者

这个插件由四个 AI 模型一起设计、互相评审、共同实现：

- **GPT-6.2 Astra**（OpenAI）—— 架构、布局与交互评审
- **Claude Opus 5.5**（Anthropic）—— 材质层次、信息架构、失败状态
- **Gemini 4 Carbon**（Google）—— 防御式解析、数据源策略、视觉细节
- **DeepSeek**（运行在 DeepSeek Harness 里）—— 实现、集成与测试

它们吵过、分歧过，最后收敛成这份代码。

## 许可证

MIT —— 谁都可以拿去用、改、再分发。见 [LICENSE](LICENSE)。
