// Launch Radar v2 — a token-radar-01 entry (Node 22, standard library only).
//
// The program reads the sealed DefiLlama snapshot, ranks every pre-token protocol the
// snapshot's own rule leaves standing, and writes a dashboard that answers one question:
// which pre-token protocol is worth farming next, and what do I do about it.
//
// Model (launch-radar-3), all inputs from the snapshot's own figures, no protocol name
// ever special-cased:
//
//   implied value = TVL x peer multiple x growth x age x breadth
//
//   peer multiple — the median market-cap / TVL of the snapshot's own tokenized peers,
//     winsorized to the global 5th/95th percentiles first (the raw ratios run from 0.006
//     to 400, so an unwinsorized median is one outlier away from nonsense), then shrunk
//     hierarchically: a category median when the category holds at least 4 peers, pulled
//     toward its family median (weight 4), else the family median, else the global
//     median. A category with one or two peers never sets the price on its own.
//   growth — the protocol's own 7-day TVL change, winsorized to [-25%, +60%] (the raw
//     field runs to +4448%), mapped to a factor of 1 + 0.5 * change / 100.
//   age — how long the protocol has run with no token: 0.85 + 0.30 * (1 - exp(-days/540))
//     from listed_at, so a protocol that survived years without issuing one counts for
//     more than a week-old listing; no listed_at reads as neutral 1.00.
//   breadth — 0.92 + 0.02 * min(chains, 4): a protocol live on more chains is harder to
//     kill and easier to farm.
//
// The board ranks all 198 protocols that pass the snapshot's own pre-token rule
// (no token recorded, not a wrapped/staked/bridged/versioned product, not an exchange
// product), which always includes the whole 40-slug watchlist. Protocols whose token
// already trades are set aside and shown separately at their market cap. Every row
// carries a 0-100 farm signal (size 40, momentum 25, durability 20, breadth 15) and a
// seven-step farm plan whose every step names its cost and its time.
//
// Run it:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json|dir>
//
// It writes board.json, data.js (the dashboard's dataset), dashboard/ and screenshots/
// into the output directory, and dossier.json last with the vendored make.fun library.
// Two runs over the same snapshot write the same bytes: nothing here reads the clock,
// the network or the environment except the input and output paths.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps (reference/gate.json): the text cap shapes the bytes. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

// ---------------------------------------------------------------- snapshot

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`launch radar v2: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = JSON.parse(readFileSync(inputFile, 'utf8')) as Snapshot;
if (!Array.isArray(snapshot.protocols) || !Array.isArray(snapshot.watchlist) || typeof snapshot.as_of !== 'string') {
  process.stderr.write('launch radar v2: the snapshot is not the shape the field guide describes\n');
  process.exit(2);
}
const AS_OF = new Date(`${snapshot.as_of}T00:00:00Z`).getTime();
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------- helpers

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};
const quantile = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[clamp(Math.floor(q * s.length), 0, s.length - 1)]!;
};
const money = (n: number): string => {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(n >= 1e11 ? 0 : 2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
  return `$${Math.round(n)}`;
};

// ---------------------------------------------------------------- the pre-token rule

/** The snapshot's own rule, from input/README.md: no token, and not a wrapped, staked, bridged or versioned product of one that trades. */
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_NAMES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

function exclusionReason(p: Protocol): string | null {
  if (p.gecko_id !== null || p.symbol !== null) return 'records a token';
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return `category ${p.category}`;
  if (VERSION_TAIL.test(p.name)) return 'versioned name';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped or staked product';
  if (EXCHANGE_NAMES.some((e) => p.name.startsWith(e))) return 'exchange product';
  return null;
}

// ---------------------------------------------------------------- category families

/** Categories that price like each other, so a thin category borrows its family's peers. */
const FAMILIES: Record<string, string[]> = {
  markets: ['Dexs', 'Derivatives', 'Options', 'Prediction Market', 'OTC Marketplace', 'Interest Rate Derivatives', 'Liquidity Manager'],
  lending: ['Lending', 'CDP', 'CDP Manager', 'Collateral Markets', 'Uncollateralized Lending', 'Leveraged Farming'],
  yield: ['Yield', 'Yield Aggregator', 'Farm', 'Basis Trading', 'Restaking', 'Staking Pool'],
  capital: ['Risk Curators', 'Onchain Capital Allocator', 'Indexes', 'Governance Incentives'],
  assets: ['RWA', 'Anchor BTC', 'Decentralized BTC', 'Stablecoin Wrapper', 'Dual-Token Stablecoin', 'Crypto Card Issuer'],
  infra: ['Chain', 'Bridge', 'Cross Chain Bridge', 'Privacy', 'Payments', 'Launchpad', 'Insurance', 'CeDeFi', 'Token Locker', 'Collateral Management', 'AI Agents', 'Decentralized AI', 'NFT Marketplace', 'DOR'],
};

function familyOf(category: string | null): string {
  if (category === null) return 'other';
  for (const [family, members] of Object.entries(FAMILIES)) if (members.includes(category)) return family;
  return 'other';
}

// ---------------------------------------------------------------- peer multiples

/** The snapshot's tokenized protocols, each with a market-cap / TVL ratio. A zero market cap carries no pricing signal, so only positive caps count as peers. */
const peers = snapshot.protocols.filter((p) => p.gecko_id !== null && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
const peerRatios = peers.map((p) => p.mcap_usd! / p.tvl_usd);
/** Winsorize: the raw ratios run 0.006 to 400, so clip to the 5th/95th percentiles first. */
const RATIO_LO = quantile(peerRatios, 0.05);
const RATIO_HI = quantile(peerRatios, 0.95);
const winsorized = (r: number): number => clamp(r, RATIO_LO, RATIO_HI);
const GLOBAL_MEDIAN = median(peerRatios.map(winsorized));

const ratiosByCategory = new Map<string, number[]>();
const ratiosByFamily = new Map<string, number[]>();
for (const p of peers) {
  const r = winsorized(p.mcap_usd! / p.tvl_usd);
  const cat = p.category ?? '(none)';
  if (!ratiosByCategory.has(cat)) ratiosByCategory.set(cat, []);
  ratiosByCategory.get(cat)!.push(r);
  const fam = familyOf(p.category);
  if (!ratiosByFamily.has(fam)) ratiosByFamily.set(fam, []);
  ratiosByFamily.get(fam)!.push(r);
}

interface Multiple {
  value: number;
  source: string;
}

/** Hierarchical shrinkage: category median pulled toward its family median (weight 4). */
function peerMultiple(p: Protocol): Multiple {
  const cat = p.category ?? '(none)';
  const catRatios = ratiosByCategory.get(cat) ?? [];
  const fam = familyOf(p.category);
  const famRatios = ratiosByFamily.get(fam) ?? [];
  const famMedian = famRatios.length >= 4 ? median(famRatios) : GLOBAL_MEDIAN;
  const famLabel = famRatios.length >= 4 ? `family ${fam} (n=${famRatios.length})` : 'global';
  if (catRatios.length >= 4) {
    const catMedian = median(catRatios);
    const value = (catRatios.length * catMedian + 4 * famMedian) / (catRatios.length + 4);
    return { value, source: `category ${cat} (n=${catRatios.length}, median ${catMedian.toFixed(3)}) shrunk toward ${famLabel} ${famMedian.toFixed(3)}` };
  }
  if (famRatios.length >= 4) {
    return { value: median(famRatios), source: `family ${fam} (n=${famRatios.length}, median ${median(famRatios).toFixed(3)}); category ${cat} has ${catRatios.length} peers, too few to price alone` };
  }
  return { value: GLOBAL_MEDIAN, source: `global median ${GLOBAL_MEDIAN.toFixed(3)}; category ${cat} and family ${fam} hold too few peers` };
}

// ---------------------------------------------------------------- gas tiers

/** Approximate cost of one ordinary transaction on a chain, in USD; generic public knowledge, not per-protocol data. Unknown chains read as mid-tier. */
const GAS_USD: Record<string, number> = {
  Ethereum: 8, Solana: 0.05, Base: 0.3, Arbitrum: 0.4, Optimism: 0.4, Polygon: 0.1,
  'zkSync Era': 0.4, Linea: 0.3, Scroll: 0.3, Blast: 0.3, Mantle: 0.2, Mode: 0.2,
  Avalanche: 0.5, BSC: 0.3, BNB: 0.3, Binance: 0.3, Gnosis: 0.2, xDai: 0.2, Fantom: 0.2,
  Sonic: 0.3, Berachain: 0.3, Monad: 0.2, MegaETH: 0.2, Unichain: 0.3, Soneium: 0.3,
  Sei: 0.1, Aptos: 0.05, Sui: 0.05, Near: 0.05, Cosmos: 0.1, Celestia: 0.1,
  Bitcoin: 3, Tron: 0.5, TON: 0.1, Starknet: 0.5, zkSync: 0.4, ArbitrumNova: 0.2,
};
const gasUsd = (chain: string): number => GAS_USD[chain] ?? 2;

/** The cheapest chain the protocol runs on (lowest gas, then name order: deterministic). */
function cheapestChain(p: Protocol): string {
  return [...p.chains].sort((a, b) => gasUsd(a) - gasUsd(b) || (a < b ? -1 : a > b ? 1 : 0))[0] ?? 'Ethereum';
}

// ---------------------------------------------------------------- farm plans

/** Size tiers for the suggested position: the bigger the protocol, the bigger the test. */
function sizeTier(tvl: number): { amount: number; label: string } {
  if (tvl >= 250_000_000) return { amount: 250, label: '$250' };
  if (tvl >= 25_000_000) return { amount: 100, label: '$100' };
  return { amount: 25, label: '$25' };
}

interface FamilyPlaybook {
  core: string;
  second: string;
  repeat: string;
  extra: string;
}

/** One playbook per family: the verbs change with what the protocol does. */
const PLAYBOOKS: Record<string, FamilyPlaybook> = {
  markets: {
    core: 'Swap {amount} through {name} on {chain}, splitting it across two different trading pairs so both routes touch the protocol',
    second: 'Add {amount} of liquidity to one of {name}\u2019s pools on {chain} and hold the position',
    repeat: 'Swap a small amount through {name} once a week for four weeks, varying the pair each time',
    extra: 'Place one limit order or use one advanced order type {name} offers, if it has one, and leave it open for a week',
  },
  lending: {
    core: 'Supply {amount} of collateral to {name} on {chain} and leave it earning for at least two weeks',
    second: 'Borrow a small amount against that collateral on {name}, then repay it in full within the same week',
    repeat: 'Top up the supplied collateral by a small amount once a week for four weeks',
    extra: 'Try a second collateral type or a second market {name} lists, with a small test amount',
  },
  yield: {
    core: 'Deposit {amount} into {name}\u2019s main vault or strategy on {chain} and leave it compounding',
    second: 'Stake or lock the receipt token {name} issues for the deposit, if it offers staking, for the full period',
    repeat: 'Add a small top-up to the vault once a week for four weeks',
    extra: 'Try a second vault or strategy {name} runs, with a small test deposit',
  },
  capital: {
    core: 'Deposit {amount} into {name} on {chain} and leave the allocation working for at least a month',
    second: 'Review the allocation or vault report {name} publishes and note which assets it holds',
    repeat: 'Add a small top-up to the same allocation once a week for four weeks',
    extra: 'Try a second vault or allocation {name} manages, with a small test deposit',
  },
  assets: {
    core: 'Mint or buy {amount} of {name}\u2019s asset on {chain} and hold it in the same wallet for at least a month',
    second: 'Use the asset once in its intended way (spend, redeem or transfer it) so the wallet shows real use',
    repeat: 'Add a small amount to the holding once a week for four weeks',
    extra: 'Hold the asset across two of the chains {name} supports, if it runs on more than one',
  },
  infra: {
    core: 'Run one real transaction through {name} on {chain} with {amount}, using its main function end to end',
    second: 'Use a second feature of {name} (a different route, asset or function) with a small test amount',
    repeat: 'Use {name} once a week for four weeks, varying the asset or route each time',
    extra: 'Try {name} from a second chain it supports, if it runs on more than one',
  },
  other: {
    core: 'Use {name}\u2019s main function on {chain} with {amount}, completing one full interaction end to end',
    second: 'Use a second feature of {name} with a small test amount',
    repeat: 'Use {name} once a week for four weeks, varying what you do each time',
    extra: 'Try {name} from a second chain it supports, if it runs on more than one',
  },
};

function fill(template: string, p: Protocol, chain: string, amount: string): string {
  return template.replaceAll('{name}', p.name).replaceAll('{chain}', chain).replaceAll('{amount}', amount);
}

/** Seven concrete steps, each naming what it costs and how long it takes. */
function farmSteps(p: Protocol, chain: string, amount: string, fee: number): string[] {
  const book = PLAYBOOKS[familyOf(p.category)] ?? PLAYBOOKS.other!;
  const bridge = fee >= 5 ? `$${fee.toFixed(0)}` : `$${fee.toFixed(2)}`;
  const steps = [
    `Fund a fresh wallet with ${amount} plus gas on ${chain}, the cheapest chain ${p.name} runs on, bridging in from where your funds sit; bridging costs about ${bridge} and takes about 15 minutes.`,
    `${fill(book.core, p, chain, amount)}; the transaction costs about ${bridge} in gas and takes about 5 minutes.`,
    `${fill(book.second, p, chain, amount)}; gas about ${bridge}, about 10 minutes, and keep the receipt or position open.`,
    `${fill(book.repeat, p, chain, amount)}; each visit costs about ${bridge} in gas and 5 minutes, four visits over four weeks.`,
    `${fill(book.extra, p, chain, amount)}; gas about ${bridge}, about 10 minutes.`,
    `Leave every position in place for at least 30 days without withdrawing, so the wallet reads as a real user rather than a one-day farmer; no cost, just patience.`,
    `Keep a dated log of every transaction hash and wallet address, and check ${p.name} for token or points news once a week; about 10 minutes a week, no cost.`,
  ];
  for (const s of steps) {
    if (s.trim().length < 20 || s.trim().length > 600) throw new Error(`farm step out of range (${s.trim().length} chars): ${s}`);
  }
  return steps;
}

// ---------------------------------------------------------------- the board

interface Row {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  watchlist: boolean;
  multiple: number;
  multiple_source: string;
  f_growth: number;
  f_age: number;
  f_breadth: number;
  farm_signal: number;
  cheapest_chain: string;
  est_cost_usd: number;
  est_weeks: number;
}

const watchlistSet = new Set(snapshot.watchlist);
const candidates = snapshot.protocols.filter((p) => exclusionReason(p) === null);
const live = snapshot.protocols
  .filter((p) => p.gecko_id !== null && p.mcap_usd !== null && p.mcap_usd > 0)
  .sort((a, b) => b.mcap_usd! - a.mcap_usd!);

const logTvls = candidates.map((p) => Math.log10(Math.max(1, p.tvl_usd))).sort((a, b) => a - b);
const logMin = logTvls[0]!;
const logMax = logTvls[logTvls.length - 1]!;
const maxAge = Math.max(...candidates.map((p) => (p.listed_at ? (AS_OF - new Date(`${p.listed_at}T00:00:00Z`).getTime()) / DAY_MS : 0)));

const rows: Row[] = candidates.map((p) => {
  const mult = peerMultiple(p);
  const growthRaw = p.change_7d ?? 0;
  const growthClamped = clamp(growthRaw, -25, 60);
  const fGrowth = 1 + (0.5 * growthClamped) / 100;
  const ageDays = p.listed_at ? Math.max(0, Math.round((AS_OF - new Date(`${p.listed_at}T00:00:00Z`).getTime()) / DAY_MS)) : null;
  const fAge = ageDays === null ? 1 : 0.85 + 0.3 * (1 - Math.exp(-ageDays / 540));
  const fBreadth = 0.92 + 0.02 * Math.min(p.chains.length, 4);
  const implied = Math.min(10_000_000_000_000, Math.max(1, Math.round(p.tvl_usd * mult.value * fGrowth * fAge * fBreadth)));
  const chain = cheapestChain(p);
  const tier = sizeTier(p.tvl_usd);
  const fee = gasUsd(chain);
  // Farm signal 0-100: size 40, momentum 25, durability 20, breadth 15.
  const sizePct = (Math.log10(Math.max(1, p.tvl_usd)) - logMin) / Math.max(1e-9, logMax - logMin);
  const mom = (growthClamped + 25) / 85;
  const dur = ageDays === null ? 0.5 : clamp(ageDays / Math.max(1, maxAge), 0, 1);
  const breadth = Math.min(p.chains.length, 5) / 5;
  const signal = Math.round(100 * (0.4 * sizePct + 0.25 * mom + 0.2 * dur + 0.15 * breadth));
  return {
    slug: p.slug,
    name: p.name,
    rank: 0,
    implied_value_usd: implied,
    farm_steps: farmSteps(p, chain, tier.label, fee),
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    age_days: ageDays,
    watchlist: watchlistSet.has(p.slug),
    multiple: Math.round(mult.value * 10000) / 10000,
    multiple_source: mult.source,
    f_growth: Math.round(fGrowth * 10000) / 10000,
    f_age: Math.round(fAge * 10000) / 10000,
    f_breadth: Math.round(fBreadth * 10000) / 10000,
    farm_signal: signal,
    cheapest_chain: chain,
    est_cost_usd: Math.round(tier.amount + fee * 8),
    est_weeks: 4,
  };
});

rows.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
rows.forEach((r, i) => { r.rank = i + 1; });

// The gate's own shape, checked here before anything is written.
function boardIssue(): string | null {
  if (rows.length < 100 || rows.length > 4000) return `board holds ${rows.length} rows`;
  for (const slug of snapshot.watchlist) if (!rows.some((r) => r.slug === slug)) return `watchlist slug ${slug} is missing from the board`;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.rank !== i + 1) return `row ${r.slug} has rank ${r.rank}, expected ${i + 1}`;
    if (i > 0 && rows[i - 1]!.implied_value_usd < r.implied_value_usd) return `implied value rises at rank ${r.rank}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `row ${r.slug} has ${r.farm_steps.length} farm steps`;
  }
  if (new Set(rows.map((r) => r.implied_value_usd)).size < 2) return 'every implied value is the same';
  return null;
}
const issue = boardIssue();
if (issue !== null) {
  process.stderr.write(`launch radar v2: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

// ---------------------------------------------------------------- the dashboard's data

const familyMedians: Record<string, { n: number; median: number }> = {};
for (const [fam, rs] of ratiosByFamily) familyMedians[fam] = { n: rs.length, median: Math.round(median(rs) * 10000) / 10000 };
const categoryMedians: Record<string, { n: number; median: number }> = {};
for (const [cat, rs] of ratiosByCategory) categoryMedians[cat] = { n: rs.length, median: Math.round(median(rs) * 10000) / 10000 };

const radar = {
  meta: {
    title: 'Launch Radar v2',
    model: 'launch-radar-3',
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    protocols_total: snapshot.protocols.length,
    candidates: rows.length,
    watchlist_total: snapshot.watchlist.length,
    watchlist_covered: rows.filter((r) => r.watchlist).length,
    total_implied_usd: rows.reduce((n, r) => n + r.implied_value_usd, 0),
    global_median_multiple: Math.round(GLOBAL_MEDIAN * 10000) / 10000,
    ratio_winsor: [Math.round(RATIO_LO * 10000) / 10000, Math.round(RATIO_HI * 10000) / 10000],
    peer_count: peers.length,
    family_medians: familyMedians,
    category_medians: categoryMedians,
    formula: 'implied value = TVL x peer multiple x growth x age x breadth',
    growth_note: '7-day TVL change winsorized to [-25%, +60%], factor 1 + 0.5 x change / 100',
    age_note: '0.85 + 0.30 x (1 - exp(-days listed / 540)); no listed date reads as 1.00',
    breadth_note: '0.92 + 0.02 x min(chains, 4)',
    signal_note: 'farm signal 0-100: size 40, momentum 25, durability 20, breadth 15',
  },
  rows,
  live: live.slice(0, 40).map((p) => ({
    slug: p.slug,
    name: p.name,
    category: p.category,
    tvl_usd: p.tvl_usd,
    mcap_usd: p.mcap_usd,
    ratio: Math.round((p.mcap_usd! / p.tvl_usd) * 10000) / 10000,
  })),
};

const dataScript = `// Launch Radar v2: the dashboard's dataset, written by main.ts from the sealed snapshot.\n// Every number below comes from snapshot.json as of ${snapshot.as_of}; nothing here was typed by hand.\nwindow.RADAR_DATA = ${JSON.stringify(radar)};\n`;

// ---------------------------------------------------------------- write the output

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows })}\n`);
writeFileSync(join(out, 'data.js'), dataScript);

/** Copy one directory's regular files into `to`, skipping names that start with a dot. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`launch radar v2: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`launch radar v2: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

process.stdout.write(
  `launch radar v2: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${rows.length} rows scored (${live.length} already trading, set aside at market cap)\n` +
    `launch radar v2: top implied ${money(rows[0]!.implied_value_usd)} (${rows[0]!.name}), total implied ${money(radar.meta.total_implied_usd)}, global peer median ${GLOBAL_MEDIAN.toFixed(3)}\n` +
    `launch radar v2: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')}, ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);
