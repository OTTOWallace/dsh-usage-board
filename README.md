# dsh-usage-board

A usage board for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): **every model you added to DSH**, with the tokens and calls it has actually burned since you installed the plugin — kept strictly separate from what the vendor's own API says you used.

![Local model usage](docs/local-models.png)

![API billing usage](docs/api-billing.png)

## Two independent panels

| Panel | Where the numbers come from | What you get |
| --- | --- | --- |
| **Local models** | DSH's own `llm/stream` events | Every model registered in DSH (including ones you never called), with tokens / calls / cache reads since install |
| **API billing** | Vendor logs and bills, fetched with your account | Laozhang platform · Aliyun Bailian · DeepSeek official — each loads on its own and fails on its own |

The two never mix. Opening *Local models* makes **no network request**; opening *API billing* never touches the local counters.

## Highlights

- **Counts from the moment you install it.** Local stats start at `firstSeenAt`; historical session replay is off by default, so the numbers mean what they say.
- **Shows models you never called.** The registry comes from the DSH model service, so idle models still get a row (collapsed behind “Show N never-called models”).
- **Removed models keep their history.** A model deleted from DSH shows as *Removed* instead of vanishing and breaking your totals.
- **Flow chart per model.** A request-to-model Sankey with gradient ribbons, animated pulses on the top three flows, hover cards and click-to-pin.
- **Daily bars, hourly split, per-day tables**, all switchable between tokens and call counts, 7/30/90 days, or a custom date range.
- **Dark-mode palette.** Chart colours come from a light and a dark set, picked from the host theme (`ctx.theme`), never hardcoded into containers.

## Install

```bash
# 1. put the package somewhere on disk
git clone https://github.com/OTTOWallace/dsh-usage-board.git
cd dsh-usage-board

# 2. install it into your DSH profile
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
- Aliyun: `~/.aliyun/config.json` (`ALIYUN_PROFILE`), or `ALIBABA_CLOUD_ACCESS_KEY_ID` / `_SECRET`.
- DeepSeek: `DEEPSEEK_API_KEY` or the DSH credentials file that `DEEPSEEK_API_KEY_FILE` points at; platform usage uses the account you signed in with in DSH.

Nothing is ever written into the repository, and nothing is sent anywhere except the vendor endpoints above.

## Notes and limits

- **Local counts start at install time.** “Re-import history” only feeds the legacy aggregate, never the local panel.
- **Aliyun bills are T+1 and billing-only.** Calls made inside the free tier show as 0; the panel says so instead of guessing.
- **DeepSeek has no public usage API.** Balance is the only thing an API key can read. Daily usage comes from `platform.deepseek.com`'s private web endpoints, which are unofficial and may change at any time. This plugin parses them defensively: if the shape is unrecognised it falls back to balance only and says so — it never invents zeros. Sign in to DeepSeek inside DSH to enable it; without a sign-in the panel shows balance only.
- **Laozhang's log endpoint returns 10 rows per page** and rate-limits logins. The plugin pages concurrently, caches for 5 minutes, and backs off for ~26 s after a failed login.

## Privacy

- All runtime data stays under `$DSH_HOME/usage-board/`.
- The platform token is used only inside the Host process for the request that needs it: not persisted, not cached, not forwarded to the browser, not logged.
- `records.jsonl`, `account.json` and `state.json` are git-ignored.

## Authors

This plugin was designed, reviewed and implemented by four AI models working together:

- **GPT-6.2 Astra** (OpenAI) — architecture, layout and interaction review
- **Claude Opus 5.5** (Anthropic) — material layering, information architecture, failure states
- **Gemini 4 Carbon** (Google) — defensive parsing, data-source strategy, visual refinements
- **DeepSeek** (running inside DeepSeek Harness) — implementation, integration and testing

They argued, disagreed, and converged; the commit history is the result of that.

## License

MIT — free for anyone to use, modify and redistribute. See [LICENSE](LICENSE).
