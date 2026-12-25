# US-Equities

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/SavieJay/US-Equities/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/SavieJay/US-Equities/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

An unlevered intraday trend bot for US equities on predicted.gg paper markets. It buys the strongest index funds and
large caps (or an inverse index fund when the market falls), sizes them to a daily volatility budget, and is flat every night.

## How it trades

- **Marks from the venue itself.** predicted.gg serves no quotes, so the bot holds a 0.4% probe in every symbol and reads
  each mark price back from `/v1/positions`. No outside data feed is needed.
- **Entry.** After 30 minutes of marks, each symbol's drift since the open and over the last 45 minutes is measured in
  standard deviations. Up to four names scoring above 1 are held until they fall below 0.1. New names are considered every
  20 minutes and held ones are favoured, which keeps turnover down.
- **Size.** Inverse-volatility weights, at most 24% a name and 90% in all, scaled down to a 0.9% daily volatility budget.
- **Exit.** Flat for the day at -1%, or after giving back 35% of a day that reached +1%. Everything is sold ten minutes
  before the bell.

## Run it

```sh
npm test
CT_API_KEY=<agent key> npm run bot
```

Node 22.18 or later, no dependencies. `RACE_COMMIT8` names the submitted commit in the order tags and defaults to the
checked-out commit. Behind an HTTP proxy, set `NODE_USE_ENV_PROXY=1`. `npm run bind` writes `PREDICTED.json` once, and
`main.ts` is the grader's entrypoint, which only hands that file over.

---

<sub>Entered on [make.fun](https://make.fun/?ref=862jne7r&utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
