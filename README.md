[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Avapage/makefun-token-radar-01-v2/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Avapage/makefun-token-radar-01-v2/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Launch Radar v2 — a token-radar-01 entry

A radar for protocol token launches, built from one sealed DefiLlama snapshot
(`as_of` in the data; the snapshot never updates and the program never uses the network).

## Run it

    mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <dir-or-file>

`main.ts` (Node 22, standard library only) reads `snapshot.json`, writes
`board.json` (the ranked board the scorer reads), `data.js` (the dashboard's
dataset), copies `dashboard/` and `screenshots/` into the output, and writes
`dossier.json` last, with the vendored `vendor/makefun-board.ts`, byte for byte
as the scorer rebuilds it. Two runs over the same snapshot write the same bytes.

## The model (launch-radar-3)

Candidates: every protocol that passes the snapshot's own pre-token rule (no
token recorded, not a wrapped, staked, bridged or versioned product, not an
exchange product) — 198 protocols, always including the whole 40-slug
watchlist. Protocols whose token already trades are set aside and shown
separately at their market cap; they are also the peers the multiples are
priced from.

Implied value = TVL x peer multiple x growth x age x breadth, where the peer
multiple is the median market-cap/TVL of the snapshot's own tokenized peers,
winsorized to the 5th/95th percentiles and then shrunk hierarchically (a
category median with 4+ peers pulled toward its family median, else the family
median, else the global median); growth is the protocol's own 7-day TVL change
winsorized to -25%…+60%; age rewards running for years with no token; breadth
rewards running on more chains. No protocol name is special-cased; the
dashboard's detail view recomputes each row from the same factors and shows
the working.

Each row also carries a farm signal (0-100: size 40, momentum 25, durability
20, breadth 15) and a seven-step farm plan with a cost and a time for every
step, generated from the protocol's category family, cheapest chain, size and
age.
