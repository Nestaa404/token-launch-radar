// Launch Radar v3 — the model.
//
// One sealed snapshot in, one ranked board out. The board ranks every
// protocol the snapshot records no token for, minus wrapped/staked
// products, exchanges and versioned pools, by EXPECTED VALUE:
//
//   implied(p)  = exp(a + b * log(TVL) + effect(category))
//   effect(c)   = sum of peer residuals in c / (peers in c + 20)
//   rate(c)     = (protocols in c recording a token + 10 * prior) / (n in c + 10)
//   EV(p)       = implied(p) * rate(category)
//
// The value line (a, b) and the category effects are fitted at run time
// on the snapshot's own launched peers (market cap > 0, TVL > 0); no
// value term is a hand-set constant. The shrinkage k = 20 replaces
// v2's k = 6, which the held-out protocols below show was too
// aggressive for 128 peers. The token-record rate is the category's
// cross-sectional record in this snapshot, shrunk toward the overall
// rate with a prior of 10 — a record, not a launch probability.
//
// Both held-out protocols are recomputed on every run and shipped in
// the dashboard data, so the numbers a reader sees are the numbers
// this code produced from this snapshot:
//   time-split  peers with a listed_at date, oldest half trains,
//               younger half is scored;
//   five-fold   5-fold CV over all peers, seed 11, pooled.
// The five-fold shuffle reproduces Python's random.Random(11) order
// (MT19937), so the runtime figures match the independent Python
// gate reproduction byte for byte in method.

export interface Protocol {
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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string;
  tvl_usd: number;
  implied_value_usd: number;
  model_implied_usd: number;
  expected_value_usd: number;
  token_with: number;
  token_n: number;
  rate_shrunk: number;
  interval_low_usd: number;
  interval_high_usd: number;
  verdict: string;
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl: number;
  change7d: number | null;
  listedAt: string | null;
  ageDays: number | null;
  watchlist: boolean;
  implied: number;
  catOffset: number;
  catPeers: number;
  tokenWith: number;
  tokenN: number;
  rateRaw: number;
  rateShrunk: number;
  ev: number;
  low: number;
  high: number;
  verdict: string;
  points: number;
  reasons: string[];
  flags: string[];
  steps: string[];
}

export interface ModelScore {
  median: number;
  mean: number;
  q80: number;
  spearman: number;
  n: number;
}

export interface Validation {
  peers: number;
  a: number;
  b: number;
  timeTrain: number;
  timeTest: number;
  timeBoundary: string;
  time: Record<string, ModelScore>;
  cv: Record<string, ModelScore>;
  intervalFactor: number;
  offsets: { category: string; offset: number; peers: number }[];
}

export interface Integrity {
  protocols: number;
  watchlistCovered: number;
  watchlistTotal: number;
  boardRows: number;
  belowFloor: number;
  exclusions: { reason: string; count: number }[];
  asOf: string;
  source: string;
  floorUsd: number;
}

export interface RadarData {
  meta: {
    title: string;
    asOf: string;
    source: string;
    floorUsd: number;
    priorRate: number;
    priorWith: number;
    priorN: number;
    shrinkK: number;
    ratePrior: number;
  };
  integrity: Integrity;
  validation: Validation;
  categories: { category: string; rows: number; tokenWith: number; tokenN: number; rateShrunk: number }[];
  verdictCounts: { verdict: string; count: number }[];
  rows: RadarRow[];
}

// ---------------------------------------------------------------- snapshot

export class SnapshotError extends Error {}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not valid JSON');
  }
  if (!isRecord(raw)) throw new SnapshotError('snapshot.json is not an object');
  if (!Array.isArray(raw.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(raw.watchlist) || raw.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  }
  const protocols: Protocol[] = raw.protocols.map((entry, i) => {
    if (!isRecord(entry)) throw new SnapshotError(`protocol ${i} is not an object`);
    if (typeof entry.slug !== 'string' || typeof entry.name !== 'string') {
      throw new SnapshotError(`protocol ${i} lacks a slug or a name`);
    }
    const tvl = numOrNull(entry.tvl_usd);
    if (tvl === null) throw new SnapshotError(`protocol ${entry.slug} lacks a TVL`);
    const chains = Array.isArray(entry.chains)
      ? entry.chains.filter((c): c is string => typeof c === 'string')
      : [];
    return {
      slug: entry.slug,
      name: entry.name,
      category: strOrNull(entry.category),
      chains,
      tvl_usd: tvl,
      change_7d: numOrNull(entry.change_7d),
      mcap_usd: numOrNull(entry.mcap_usd),
      listed_at: strOrNull(entry.listed_at),
      gecko_id: strOrNull(entry.gecko_id),
      symbol: strOrNull(entry.symbol),
    };
  });
  return {
    as_of: typeof raw.as_of === 'string' ? raw.as_of : '',
    source: typeof raw.source === 'string' ? raw.source : '',
    floor_usd: numOrNull(raw.floor_usd) ?? 0,
    protocols,
    watchlist: raw.watchlist as string[],
  };
}

// ---------------------------------------------------------------- helpers

const DAY_MS = 86_400_000;

function dayNumber(iso: string | null): number | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
}

function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function averageRanks(values: number[]): number[] {
  const order = values.map((_, i) => i).sort((x, y) => values[x]! - values[y]!);
  const ranks = new Array<number>(values.length).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && values[order[j + 1]!] === values[order[i]!]) j++;
    const mid = (i + j) / 2 + 1;
    for (let t = i; t <= j; t++) ranks[order[t]!] = mid;
    i = j + 1;
  }
  return ranks;
}

function spearman(xs: number[], ys: number[]): number {
  const rx = averageRanks(xs);
  const ry = averageRanks(ys);
  const n = xs.length;
  const mx = rx.reduce((s, v) => s + v, 0) / n;
  const my = ry.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i]! - mx) * (ry[i]! - my);
    dx += (rx[i]! - mx) ** 2;
    dy += (ry[i]! - my) ** 2;
  }
  const den = Math.sqrt(dx * dy);
  return den > 0 ? num / den : 0;
}

function scoreOf(preds: number[], actuals: number[]): ModelScore {
  const errs = preds
    .map((p, i) => Math.abs(Math.log(p) - Math.log(actuals[i]!)))
    .sort((x, y) => x - y);
  const q80 = errs[Math.min(errs.length - 1, Math.floor(0.8 * errs.length))]!;
  return {
    median: median(errs),
    mean: errs.reduce((s, v) => s + v, 0) / errs.length,
    q80,
    spearman: spearman(preds, actuals),
    n: errs.length,
  };
}

// Python-compatible MT19937 (random.Random with an int seed), so the
// five-fold order below is the same order the Python gate used.
export class PyRandom {
  private mt: Uint32Array;
  private index: number;

  constructor(seed: number) {
    this.mt = new Uint32Array(624);
    this.index = 624;
    this.initByArray([seed >>> 0]);
  }

  private initGenrand(seed: number): void {
    this.mt[0] = seed >>> 0;
    for (let i = 1; i < 624; i++) {
      const prev = this.mt[i - 1]!;
      this.mt[i] = (Math.imul(1812433253, prev ^ (prev >>> 30)) + i) >>> 0;
    }
    this.index = 624;
  }

  private initByArray(key: number[]): void {
    this.initGenrand(19650218);
    let i = 1;
    let j = 0;
    const k = Math.max(624, key.length);
    for (let n = 0; n < k; n++) {
      const prev = this.mt[i - 1]!;
      this.mt[i] =
        (this.mt[i]! ^ Math.imul(prev ^ (prev >>> 30), 1664525)) + key[j]! + j;
      this.mt[i] = this.mt[i]! >>> 0;
      i++;
      j++;
      if (i >= 624) {
        this.mt[0] = this.mt[623]!;
        i = 1;
      }
      if (j >= key.length) j = 0;
    }
    for (let n = 0; n < 623; n++) {
      const prev = this.mt[i - 1]!;
      this.mt[i] = (this.mt[i]! ^ Math.imul(prev ^ (prev >>> 30), 1566083941)) - i;
      this.mt[i] = this.mt[i]! >>> 0;
      i++;
      if (i >= 624) {
        this.mt[0] = this.mt[623]!;
        i = 1;
      }
    }
    this.mt[0] = 0x80000000;
  }

  nextUint32(): number {
    if (this.index >= 624) {
      const mt = this.mt;
      for (let i = 0; i < 624; i++) {
        const y = (mt[i]! & 0x80000000) | (mt[(i + 1) % 624]! & 0x7fffffff);
        mt[i] = mt[(i + 397) % 624]! ^ (y >>> 1) ^ ((y & 1) === 1 ? 0x9908b0df : 0);
      }
      this.index = 0;
    }
    let y = this.mt[this.index++]!;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  private randbelow(n: number): number {
    const bits = n.toString(2).length;
    let r = this.nextUint32() >>> (32 - bits);
    while (r >= n) r = this.nextUint32() >>> (32 - bits);
    return r;
  }

  shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.randbelow(i + 1);
      const tmp = arr[i]!;
      arr[i] = arr[j]!;
      arr[j] = tmp;
    }
    return arr;
  }
}

// ---------------------------------------------------------------- the fit

const SHRINK_K = 20;
const RATE_PRIOR = 10;

interface Fit {
  a: number;
  b: number;
  offsets: Map<string, number>;
  peerCounts: Map<string, number>;
}

function catKey(p: Protocol): string {
  return p.category ?? '(none)';
}

function fitLine(peers: Protocol[]): { a: number; b: number } {
  const xs = peers.map((p) => Math.log(p.tvl_usd));
  const ys = peers.map((p) => Math.log(p.mcap_usd!));
  const n = xs.length;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i]! - mx) * (ys[i]! - my);
    sxx += (xs[i]! - mx) ** 2;
  }
  const b = sxy / sxx;
  return { a: my - b * mx, b };
}

function fitModel(peers: Protocol[], k: number): Fit {
  const { a, b } = fitLine(peers);
  const sums = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const p of peers) {
    const key = catKey(p);
    const resid = Math.log(p.mcap_usd!) - (a + b * Math.log(p.tvl_usd));
    sums.set(key, (sums.get(key) ?? 0) + resid);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const offsets = new Map<string, number>();
  for (const [key, sum] of sums) offsets.set(key, sum / (counts.get(key)! + k));
  return { a, b, offsets, peerCounts: counts };
}

function predictWith(fit: Fit, p: Protocol): number {
  return Math.exp(fit.a + fit.b * Math.log(p.tvl_usd) + (fit.offsets.get(catKey(p)) ?? 0));
}

// The v1 hand-set baseline, kept only so the validation table can
// score it on the same splits. Nothing on the board uses it.
const V1_CAT_MULT: Record<string, number> = {
  Bridge: 0.85, 'Canonical Bridge': 0.85, 'Cross Chain Bridge': 0.85,
  'Liquid Staking': 0.85, 'Liquid Restaking': 0.85, 'Restaked BTC': 0.85,
  'Staking Pool': 0.85, Restaking: 0.85, RWA: 0.9, Chain: 0.9,
};

function v1Predict(p: Protocol, asOfDay: number): number {
  const raw = p.change_7d ?? 0;
  const clamped = Math.max(-60, Math.min(120, raw));
  const growth = 1 + (clamped / 100) * 0.5;
  const listed = dayNumber(p.listed_at);
  const age = listed === null ? 365 : Math.max(0, asOfDay - listed);
  const maturity = 0.6 + 0.4 * (Math.min(age, 1095) / 1095);
  const chain = 0.9 + 0.2 * (Math.min(p.chains.length, 10) / 10);
  const cat = V1_CAT_MULT[p.category ?? ''] ?? 1;
  return p.tvl_usd * 0.25 * growth * maturity * chain * cat;
}

type ModelKind = 'v1' | 'v2k6' | 'v3k20' | 'loglog';

function predictor(train: Protocol[], kind: ModelKind, asOfDay: number): (p: Protocol) => number {
  if (kind === 'v1') return (p) => v1Predict(p, asOfDay);
  if (kind === 'loglog') {
    const { a, b } = fitLine(train);
    return (p) => Math.exp(a + b * Math.log(p.tvl_usd));
  }
  const fit = fitModel(train, kind === 'v3k20' ? SHRINK_K : 6);
  return (p) => predictWith(fit, p);
}

function runProtocol(
  peers: Protocol[],
  splits: { train: number[]; test: number[] }[],
  asOfDay: number,
): Record<string, ModelScore> {
  const kinds: ModelKind[] = ['v1', 'v2k6', 'v3k20', 'loglog'];
  const out: Record<string, ModelScore> = {};
  for (const kind of kinds) {
    const held = new Map<number, number>();
    for (const split of splits) {
      const predict = predictor(split.train.map((i) => peers[i]!), kind, asOfDay);
      for (const i of split.test) held.set(i, predict(peers[i]!));
    }
    const order = [...held.keys()].sort((x, y) => x - y);
    out[kind] = scoreOf(
      order.map((i) => held.get(i)!),
      order.map((i) => peers[i]!.mcap_usd!),
    );
  }
  return out;
}

function validate(peers: Protocol[], asOfDay: number, full: Fit): Validation {
  const dated = peers
    .filter((p) => p.listed_at !== null)
    .sort((x, y) => (x.listed_at! < y.listed_at! ? -1 : x.listed_at! > y.listed_at! ? 1 : 0));
  const half = Math.floor(dated.length / 2);
  const position = new Map<Protocol, number>(peers.map((p, i) => [p, i]));
  const timeSplit = {
    train: dated.slice(0, half).map((p) => position.get(p)!),
    test: dated.slice(half).map((p) => position.get(p)!),
  };
  const time = runProtocol(peers, [timeSplit], asOfDay);

  const order = new PyRandom(11).shuffle(peers.map((_, i) => i));
  const folds: number[][] = [[], [], [], [], []];
  order.forEach((idx, pos) => folds[pos % 5]!.push(idx));
  const cvSplits = folds.map((test, f) => ({
    train: folds.filter((_, j) => j !== f).flat(),
    test,
  }));
  const cv = runProtocol(peers, cvSplits, asOfDay);

  const offsets = [...full.offsets.entries()]
    .map(([category, offset]) => ({ category, offset, peers: full.peerCounts.get(category) ?? 0 }))
    .sort((x, y) => Math.abs(y.offset) - Math.abs(x.offset));

  return {
    peers: peers.length,
    a: full.a,
    b: full.b,
    timeTrain: timeSplit.train.length,
    timeTest: timeSplit.test.length,
    timeBoundary: `${dated[half - 1]?.listed_at ?? ''} .. ${dated[half]?.listed_at ?? ''}`,
    time,
    cv,
    intervalFactor: Math.exp(cv.v3k20!.q80),
    offsets,
  };
}

// ---------------------------------------------------------------- eligibility

const PRODUCT_CATS = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

function recordsToken(p: Protocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

function screen(protocols: Protocol[]): { kept: Protocol[]; exclusions: { reason: string; count: number }[] } {
  const steps: { reason: string; drops: (p: Protocol) => boolean }[] = [
    { reason: 'records a token (gecko_id or symbol present)', drops: recordsToken },
    { reason: 'exchange or wrapped/staked/bridged product category', drops: (p) => p.category !== null && PRODUCT_CATS.has(p.category) },
    { reason: 'versioned pool name (ends in V2, 2.0, …)', drops: (p) => VERSIONED.test(p.name) },
    { reason: 'wrapped / staked / staking in the name', drops: (p) => WRAPPED_WORD.test(p.name) },
    { reason: 'name begins with an exchange name', drops: (p) => EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x)) },
  ];
  let rest = protocols;
  const exclusions: { reason: string; count: number }[] = [];
  for (const step of steps) {
    const dropped = rest.filter(step.drops);
    exclusions.push({ reason: step.reason, count: dropped.length });
    rest = rest.filter((p) => !step.drops(p));
  }
  return { kept: rest, exclusions };
}

// ---------------------------------------------------------------- farm plan

const GAS_ASSUMPTION: Record<string, string> = {
  Ethereum: 'Ethereum mainnet gas is the swing cost: budget $8–25 per transaction (planning assumption, not a quote) and batch actions into few sessions',
  Solana: 'Solana fees are small: budget under $0.10 per transaction (planning assumption) and keep a small SOL buffer for fees',
  Bitcoin: 'Bitcoin-side actions settle slowly: budget $3–15 per transaction (planning assumption) and avoid peak-fee windows',
};

function gasNote(p: Protocol): string {
  for (const chain of p.chains) {
    const note = GAS_ASSUMPTION[chain];
    if (note) return note;
  }
  const first = p.chains[0] ?? 'its home chain';
  return `On ${first}, budget $0.50–2.00 per transaction (planning assumption, not a quote) and keep a small native-token buffer for fees`;
}

const CATEGORY_ACTION: Record<string, string> = {
  Dexs: 'Trade through the core pools weekly and, if the interface offers it, place a small two-sided liquidity position you can exit in one transaction',
  Lending: 'Supply a small position in a main market and open a modest, well-collateralised borrow so both sides of the account show real use',
  'Risk Curators': 'Deposit into one curated vault through the curator interface and leave the position in place; curator points, if any, usually reward steady vault balances',
  Yield: 'Enter the main yield product with a small position and let it run; harvest or compound on a fixed weekly cadence rather than daily',
  'Yield Aggregator': 'Route a small position through the aggregator into one strategy and keep it there; avoid churning between strategies chasing headline APY',
  RWA: 'Complete the onboarding the product actually offers (KYC where required) and hold a small position in the flagship asset; do not use workarounds around eligibility checks',
  Derivatives: 'Trade small size on the main market with strict margin limits; the goal is a record of real usage, not leverage income',
  CDP: 'Open a small, over-collateralised position and keep the health factor comfortably high; never let a farm position sit near liquidation',
  'Basis Trading': 'Run the delta-neutral basis position at small size only if you can monitor funding daily; otherwise use the product in its simplest deposit form',
  'Onchain Capital Allocator': 'Allocate a small amount through the allocator into one strategy and review the allocation weekly instead of rotating',
  'Prediction Market': 'Take small, genuine positions in liquid markets you actually have a view on; wash volume is usually filtered and can disqualify an account',
  'CDP Manager': 'Use the manager to open and maintain one small position, and let its automation handle rebalances rather than trading manually',
};

function farmSteps(p: Protocol, verdict: string, ev: number): string[] {
  const chainList = p.chains.length > 0 ? p.chains.join(', ') : 'its home chain';
  const action =
    CATEGORY_ACTION[p.category ?? ''] ??
    'Use the core product the way a real user would: one genuine position or transaction set, repeated on a weekly cadence';
  const capital =
    verdict === 'Farm first'
      ? 'Planning assumption: stage $250 first, then up to $1,000 of core capital only after two clean weekly reviews; size down if the interval low end would hurt to lose'
      : verdict === 'Worth farming'
        ? 'Planning assumption: $100–250 of test capital, reviewed weekly; add only if usage stays cheap and the protocol keeps shipping'
        : verdict === 'Speculative'
          ? 'Planning assumption: $50–100 maximum test capital; treat any points as a lottery ticket and cap total gas spend before you start'
          : 'Planning assumption: no dedicated capital for now; revisit only if expected value or the category token record improves on a fresher snapshot';
  const evText = ev >= 1e6 ? `$${(ev / 1e6).toFixed(1)}M` : `$${Math.round(ev).toLocaleString('en-US')}`;
  return [
    `Start on ${chainList}: create a fresh wallet, fund it with the test amount plus a gas buffer, and connect only through the protocol's official interface`,
    action,
    gasNote(p),
    capital,
    'Keep a simple log of every transaction (date, action, gas paid) so the true cost of the farm is known, not guessed, at review time',
    `Review after 8–12 weeks (planning assumption for the hold): expected value here is ${evText} with a wide model interval, so exit or rotate if costs pass 10% of capital or the product stalls`,
  ];
}

// ---------------------------------------------------------------- verdict

interface Judgement {
  verdict: string;
  points: number;
  reasons: string[];
  flags: string[];
}

function judge(p: Protocol, ev: number, rateShrunk: number, catPeers: number, floorUsd: number, asOfDay: number): Judgement {
  let points = 0;
  const reasons: string[] = [];
  const flags: string[] = [];

  if (ev >= 20e6) { points += 3; reasons.push('expected value in the top band (≥ $20M): +3'); }
  else if (ev >= 10e6) { points += 2; reasons.push('expected value ≥ $10M: +2'); }
  else if (ev >= 4e6) { points += 1; reasons.push('expected value ≥ $4M: +1'); }
  else reasons.push('expected value below $4M: +0');

  if (rateShrunk >= 0.6) { points += 2; reasons.push('category token record strong (shrunk rate ≥ 60%): +2'); }
  else if (rateShrunk >= 0.45) { points += 1; reasons.push('category token record near the overall rate: +1'); }
  else if (rateShrunk < 0.3) { points -= 1; reasons.push('category rarely records a token (shrunk rate < 30%): −1'); }
  else reasons.push('category token record middling: +0');

  if (p.tvl_usd >= floorUsd) { points += 1; reasons.push('TVL at or above the $50M watchlist floor: +1'); }
  else reasons.push('TVL below the $50M floor — earlier, thinner evidence: +0');

  const chg = p.change_7d;
  if (chg !== null && chg >= 10) { points += 1; reasons.push('TVL up ≥ 10% in 7 days — activity signal only, not a value term: +1'); }
  else if (chg !== null && chg <= -15) { points -= 1; reasons.push('TVL down ≥ 15% in 7 days — activity signal only: −1'); }

  if (catPeers <= 2) { points -= 1; flags.push(`category value effect rests on ${catPeers} peer(s) — thin evidence`); reasons.push('thin peer evidence for the category effect: −1'); }

  const listed = dayNumber(p.listed_at);
  if (listed !== null && asOfDay - listed >= 730) { points += 1; reasons.push('tracked for 2+ years — an established surface to farm: +1'); }
  if (listed === null) flags.push('no listed_at date in the snapshot — age unknown');

  const verdict = points >= 5 ? 'Farm first' : points >= 3 ? 'Worth farming' : points >= 1 ? 'Speculative' : 'Skip for now';
  return { verdict, points, reasons, flags };
}

// ---------------------------------------------------------------- build

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const asOfDay = dayNumber(snapshot.as_of) ?? 0;
  const peers = snapshot.protocols.filter((p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0);
  const full = fitModel(peers, SHRINK_K);
  const validation = validate(peers, asOfDay, full);

  // Category token record over the whole snapshot universe.
  const catN = new Map<string, number>();
  const catWith = new Map<string, number>();
  let totalWith = 0;
  for (const p of snapshot.protocols) {
    const key = catKey(p);
    catN.set(key, (catN.get(key) ?? 0) + 1);
    if (recordsToken(p)) {
      catWith.set(key, (catWith.get(key) ?? 0) + 1);
      totalWith++;
    }
  }
  const priorRate = totalWith / snapshot.protocols.length;
  const rateOf = (key: string): number =>
    ((catWith.get(key) ?? 0) + RATE_PRIOR * priorRate) / ((catN.get(key) ?? 0) + RATE_PRIOR);

  const { kept, exclusions } = screen(snapshot.protocols);
  const watch = new Set(snapshot.watchlist);
  const factor = validation.intervalFactor;

  const scored = kept.map((p) => {
    const key = catKey(p);
    const implied = predictWith(full, p);
    const rateShrunk = rateOf(key);
    const ev = implied * rateShrunk;
    const catPeers = full.peerCounts.get(key) ?? 0;
    const judgement = judge(p, ev, rateShrunk, catPeers, snapshot.floor_usd, asOfDay);
    const listed = dayNumber(p.listed_at);
    const row: RadarRow = {
      rank: 0,
      slug: p.slug,
      name: p.name,
      category: key,
      chains: p.chains,
      tvl: p.tvl_usd,
      change7d: p.change_7d,
      listedAt: p.listed_at,
      ageDays: listed === null ? null : Math.max(0, asOfDay - listed),
      watchlist: watch.has(p.slug),
      implied,
      catOffset: full.offsets.get(key) ?? 0,
      catPeers,
      tokenWith: catWith.get(key) ?? 0,
      tokenN: catN.get(key) ?? 0,
      rateRaw: (catWith.get(key) ?? 0) / Math.max(1, catN.get(key) ?? 0),
      rateShrunk,
      ev,
      low: ev / factor,
      high: ev * factor,
      verdict: judgement.verdict,
      points: judgement.points,
      reasons: judgement.reasons,
      flags: judgement.flags,
      steps: farmSteps(p, judgement.verdict, ev),
    };
    return row;
  });

  scored.sort((x, y) => y.ev - x.ev || (x.slug < y.slug ? -1 : x.slug > y.slug ? 1 : 0));
  scored.forEach((row, i) => {
    row.rank = i + 1;
  });

  const board: BoardRow[] = scored.map((r) => ({
    rank: r.rank,
    slug: r.slug,
    name: r.name,
    category: r.category,
    tvl_usd: r.tvl,
    // The board's implied value is the entry's value claim: expected
    // value, so the board is sorted by the number it publishes.
    implied_value_usd: Math.round(r.ev),
    model_implied_usd: Math.round(r.implied),
    expected_value_usd: Math.round(r.ev),
    token_with: r.tokenWith,
    token_n: r.tokenN,
    rate_shrunk: Number(r.rateShrunk.toFixed(6)),
    interval_low_usd: Math.round(r.low),
    interval_high_usd: Math.round(r.high),
    verdict: r.verdict,
    farm_steps: r.steps,
  }));

  const covered = snapshot.watchlist.filter((s) => scored.some((r) => r.slug === s)).length;
  const catRows = new Map<string, number>();
  for (const r of scored) catRows.set(r.category, (catRows.get(r.category) ?? 0) + 1);
  const categories = [...catRows.entries()]
    .map(([category, rows]) => ({
      category,
      rows,
      tokenWith: catWith.get(category) ?? 0,
      tokenN: catN.get(category) ?? 0,
      rateShrunk: rateOf(category),
    }))
    .sort((x, y) => y.rows - x.rows || (x.category < y.category ? -1 : 1));

  const verdictOrder = ['Farm first', 'Worth farming', 'Speculative', 'Skip for now'];
  const verdictCounts = verdictOrder.map((verdict) => ({
    verdict,
    count: scored.filter((r) => r.verdict === verdict).length,
  }));

  const radar: RadarData = {
    meta: {
      title: 'Launch Radar v3',
      asOf: snapshot.as_of,
      source: snapshot.source,
      floorUsd: snapshot.floor_usd,
      priorRate,
      priorWith: totalWith,
      priorN: snapshot.protocols.length,
      shrinkK: SHRINK_K,
      ratePrior: RATE_PRIOR,
    },
    integrity: {
      protocols: snapshot.protocols.length,
      watchlistCovered: covered,
      watchlistTotal: snapshot.watchlist.length,
      boardRows: scored.length,
      belowFloor: scored.filter((r) => r.tvl < snapshot.floor_usd).length,
      exclusions,
      asOf: snapshot.as_of,
      source: snapshot.source,
      floorUsd: snapshot.floor_usd,
    },
    validation,
    categories,
    verdictCounts,
    rows: scored,
  };
  return { board, radar };
}

// ---------------------------------------------------------------- gate self-check

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100–4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'board holds a duplicate slug';
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `board misses ${missing.length} watchlist slug(s): ${missing.slice(0, 5).join(', ')}`;
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `rank ${i + 1} is ${r.rank}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.implied_value_usd > 100_000_000_000_000) return `${r.slug} implied value over the cap`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'every row shares one implied value: that ranks nothing';
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
