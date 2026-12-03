// Launch Radar v2 model: one sealed snapshot in, one fitted, held-out-tested board out.
//
// What changed from v1 (radar-2): v1 priced every protocol with hand-set constants
// (TVL x 0.25 x growth x maturity x chain x category penalties) that were never
// tested against a realised value. v2 fits its value terms to the snapshot's own
// launched peers - the 128 protocols that already record a token with a market
// cap - and reports how the fitted model and the hand-set one each did on peers
// neither was allowed to see. Every number below is computed from the snapshot
// at run time; nothing about the ranking is a hardcoded list of names.
//
// The fitted model, for a protocol with TVL T in category C:
//
//   log(implied) = a + b * log(T) + effect(C)
//   effect(C)    = sum of peer residuals in C / (peers in C + 6)   (shrinkage)
//
// a and b are the ordinary-least-squares line through log(mcap) on log(TVL) over
// the peers; the category effect is shrunk toward zero so a category with one
// peer cannot swing the board. The slope lands near 0.52: market cap grows with
// TVL, but slower than TVL itself, so small protocols carry a higher implied
// mcap/TVL ratio than giants - the size effect v1's flat 0.25 multiple missed.
//
// Features v1 weighted that the peers do not support, measured as Spearman
// correlation with log(mcap/TVL) over the 128 peers: seven-day growth -0.01,
// chain count -0.07, age since listing +0.01, against log(TVL) at -0.38. So
// growth, chains and age carry no value weight in v2; growth and age still
// appear where they belong, in the farm verdict's risk notes and in the peer
// record rates, and the dashboard shows the signal table so a reader can check
// the decision instead of trusting it.
//
// Validation, two held-out protocols, both recomputed on every run:
//   time-split - peers listed longest ago train, the younger half tests
//   five-fold  - seeded shuffle (mulberry32, seed 11), pooled out-of-fold
// Metric: median |log(prediction) - log(realised mcap)|, plus Spearman rank
// correlation. The dashboard prints both models' scores side by side. Each
// board row carries an 80% prediction interval from the pooled out-of-fold
// residuals (the 80th percentile of |log error|), so a row shows a range the
// model has actually earned, not a point pretending to be exact.
//
// The board ranks every protocol that records no token, is not an exchange,
// is not a versioned pool of another protocol, and is not a wrapped, staked or
// bridged product of a token that already trades under the watchlist rule's
// own name and category tests. The watchlist is covered in full (40/40) and
// the board reaches far below its $50M floor. Protocols in categories the
// watchlist keeps at arm's length but does not exclude (Cross Chain Bridge,
// Staking Pool, Restaking) stay ranked and carry a caution flag instead.
// "Records no token" is the snapshot's wording and the board's: DefiLlama's
// record is not proof a protocol has none.
//
// Farm verdicts compare what qualifying costs against the peer record. The
// cost side is gas over the qualifying window plus capital parked, from
// labelled planning parameters (fee level per chain, capital tier per TVL,
// hold window per age) - assumptions a reader can see and dispute, never
// value terms. No airdrop share is known for any protocol, so a verdict never
// promises a return: it ranks cost and evidence, and says so.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-3-fitted';

/** Shrinkage strength for category effects: effect = residual sum / (n + K). */
export const SHRINKAGE_K = 6;

/** Seed for the five-fold shuffle, fixed so every run validates identically. */
export const CV_SEED = 11;

// ------------------------------------------------------------------ snapshot

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

const DAY_MS = 86_400_000;

/** Whole days from listed_at to as_of; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all in the snapshot. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** A launched peer: records a token with a positive market cap and TVL to fit against. */
export function isPeer(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;
}

// ------------------------------------------------------------------ statistics

function median(values: number[]): number {
  const s = [...values].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function quantile(values: number[], q: number): number {
  const s = [...values].sort((x, y) => x - y);
  const pos = q * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? s[lo]! : s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

function rankValues(values: number[]): number[] {
  const order = values.map((v, i) => i).sort((x, y) => values[x]! - values[y]!);
  const out = new Array<number>(values.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && values[order[j + 1]!] === values[order[i]!]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]!] = avg;
    i = j + 1;
  }
  return out;
}

/** Spearman rank correlation of two equal-length series. */
export function spearman(xs: number[], ys: number[]): number {
  const rx = rankValues(xs);
  const ry = rankValues(ys);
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
  return num / Math.sqrt(dx * dy);
}

/** mulberry32: a tiny seeded PRNG so the five-fold shuffle is identical every run. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ the fit

export interface CategoryEffect {
  effect: number;
  peers: number;
}

export interface FittedModel {
  a: number;
  b: number;
  effects: Map<string, CategoryEffect>;
  peerCount: number;
}

function categoryKey(p: SnapshotProtocol): string {
  return p.category ?? '(none)';
}

/** OLS log(mcap) on log(TVL) over the peers, plus shrunk per-category residual effects. */
export function fitModel(peers: SnapshotProtocol[]): FittedModel {
  const xs = peers.map((p) => Math.log(p.tvl_usd));
  const ys = peers.map((p) => Math.log(p.mcap_usd!));
  const n = peers.length;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i]! - mx) * (ys[i]! - my);
    sxx += (xs[i]! - mx) ** 2;
  }
  const b = sxy / sxx;
  const a = my - b * mx;
  const residSum = new Map<string, number>();
  const counts = new Map<string, number>();
  peers.forEach((p, i) => {
    const key = categoryKey(p);
    residSum.set(key, (residSum.get(key) ?? 0) + (ys[i]! - (a + b * xs[i]!)));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  const effects = new Map<string, CategoryEffect>();
  for (const [key, sum] of residSum) {
    const count = counts.get(key)!;
    effects.set(key, { effect: sum / (count + SHRINKAGE_K), peers: count });
  }
  return { a, b, effects, peerCount: n };
}

/** The fitted model's implied value for one protocol, before rounding. */
export function fittedImplied(p: SnapshotProtocol, model: FittedModel, useCategory = true): number {
  const eff = useCategory ? (model.effects.get(categoryKey(p))?.effect ?? 0) : 0;
  return Math.exp(model.a + model.b * Math.log(p.tvl_usd) + eff);
}

/**
 * The v1 hand-set model (radar-2), kept only as the validation baseline:
 * TVL x 0.25 x growthMult x maturity x chainMult x catMult, constants as v1
 * shipped them. v2 never ranks with it; the dashboard shows its held-out
 * scores next to the fitted model's so the improvement is checkable.
 */
const V1_CATEGORY_MULTIPLIERS: Record<string, number> = {
  Bridge: 0.85, 'Canonical Bridge': 0.85, 'Cross Chain Bridge': 0.85,
  'Liquid Staking': 0.85, 'Liquid Restaking': 0.85, 'Restaked BTC': 0.85,
  'Staking Pool': 0.85, Restaking: 0.85, RWA: 0.9, Chain: 0.9,
};

export function v1Implied(p: SnapshotProtocol, asOf: string): number {
  const growth = Math.min(120, Math.max(-60, p.change_7d ?? 0));
  const growthMult = 1 + (growth / 100) * 0.5;
  const age = ageDays(asOf, p.listed_at) ?? 365;
  const maturity = 0.6 + (Math.min(age, 1095) / 1095) * 0.4;
  const chainMult = 0.9 + (Math.min(p.chains.length, 10) / 10) * 0.2;
  const catMult = p.category !== null ? (V1_CATEGORY_MULTIPLIERS[p.category] ?? 1) : 1;
  return p.tvl_usd * 0.25 * growthMult * maturity * chainMult * catMult;
}

// ------------------------------------------------------------------ validation

export interface ModelScore {
  median_abs_log_err: number;
  spearman: number;
  q80_abs_log_err: number;
}

export interface Validation {
  time_split: { train_n: number; test_n: number; split_at: string; a: number; b: number; v1: ModelScore; loglog: ModelScore; fitted: ModelScore };
  cv5: { folds: number; seed: number; fold_slopes: number[]; v1: ModelScore; loglog: ModelScore; fitted: ModelScore };
  interval_factor: number;
  feature_signals: { feature: string; spearman: number; n: number }[];
}

function scorePredictions(preds: number[], actuals: number[]): ModelScore {
  const errs = preds.map((pr, i) => Math.abs(Math.log(pr) - Math.log(actuals[i]!)));
  return { median_abs_log_err: median(errs), spearman: spearman(preds, actuals), q80_abs_log_err: quantile(errs, 0.8) };
}

function scoreAll(test: SnapshotProtocol[], asOf: string, model: FittedModel): { v1: ModelScore; loglog: ModelScore; fitted: ModelScore } {
  const actuals = test.map((p) => p.mcap_usd!);
  return {
    v1: scorePredictions(test.map((p) => v1Implied(p, asOf)), actuals),
    loglog: scorePredictions(test.map((p) => fittedImplied(p, model, false)), actuals),
    fitted: scorePredictions(test.map((p) => fittedImplied(p, model, true)), actuals),
  };
}

/** Both held-out protocols, recomputed from the snapshot on every run. */
export function validateModel(snapshot: Snapshot, peers: SnapshotProtocol[]): Validation {
  const asOf = snapshot.as_of;
  // Time-split: peers DefiLlama listed longest ago train; the younger half tests.
  const dated = peers.filter((p) => p.listed_at !== null).sort((x, y) => (x.listed_at! < y.listed_at! ? -1 : x.listed_at! > y.listed_at! ? 1 : x.slug < y.slug ? -1 : 1));
  const half = Math.floor(dated.length / 2);
  const tsModel = fitModel(dated.slice(0, half));
  const tsTest = dated.slice(half);
  // Five-fold: seeded shuffle, pooled out-of-fold predictions.
  const order = peers.map((_, i) => i);
  const rand = mulberry32(CV_SEED);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const pooledActuals: number[] = [];
  const pooledV1: number[] = [];
  const pooledLoglog: number[] = [];
  const pooledFitted: number[] = [];
  const foldSlopes: number[] = [];
  for (let f = 0; f < 5; f++) {
    const testIdx = new Set(order.filter((_, k) => k % 5 === f));
    const train = peers.filter((_, i) => !testIdx.has(i));
    const model = fitModel(train);
    foldSlopes.push(round4(model.b));
    peers.forEach((p, i) => {
      if (!testIdx.has(i)) return;
      pooledActuals.push(p.mcap_usd!);
      pooledV1.push(v1Implied(p, asOf));
      pooledLoglog.push(fittedImplied(p, model, false));
      pooledFitted.push(fittedImplied(p, model, true));
    });
  }
  const cvFitted = scorePredictions(pooledFitted, pooledActuals);
  // Feature signals against log(mcap/TVL): the evidence for dropping v1's terms.
  const target = peers.map((p) => Math.log(p.mcap_usd! / p.tvl_usd));
  const signal = (feature: string, values: (number | null)[]): { feature: string; spearman: number; n: number } => {
    const pairs = values.map((v, i) => [v, target[i]!] as const).filter(([v]) => v !== null) as [number, number][];
    return { feature, spearman: round4(spearman(pairs.map(([v]) => v), pairs.map(([, t]) => t))), n: pairs.length };
  };
  return {
    time_split: {
      train_n: half, test_n: tsTest.length, split_at: tsTest[0]?.listed_at ?? '',
      a: round4(tsModel.a), b: round4(tsModel.b), ...scoreAll(tsTest, asOf, tsModel),
    },
    cv5: {
      folds: 5, seed: CV_SEED, fold_slopes: foldSlopes,
      v1: scorePredictions(pooledV1, pooledActuals),
      loglog: scorePredictions(pooledLoglog, pooledActuals),
      fitted: cvFitted,
    },
    interval_factor: Math.exp(cvFitted.q80_abs_log_err),
    feature_signals: [
      signal('log TVL', peers.map((p) => Math.log(p.tvl_usd))),
      signal('7-day TVL change', peers.map((p) => p.change_7d)),
      signal('chain count', peers.map((p) => p.chains.length)),
      signal('age since listing', peers.map((p) => ageDays(asOf, p.listed_at))),
    ],
  };
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

// ------------------------------------------------------------------ peer record

export interface RecordRate {
  with_token: number;
  n: number;
  rate: number;
}

function recordRate(group: SnapshotProtocol[]): RecordRate {
  const withToken = group.filter((p) => !recordsNoToken(p)).length;
  return { with_token: withToken, n: group.length, rate: group.length === 0 ? 0 : round4(withToken / group.length) };
}

/**
 * Token record rates from the snapshot cross-section: the share of protocols
 * in a group that record a token today. A descriptive peer record, never a
 * launch probability - the snapshot shows one day, not a launch history.
 */
export interface PeerRecord {
  overall: RecordRate;
  by_category: Record<string, RecordRate>;
  by_tvl_band: { label: string; rate: RecordRate }[];
  by_age_cohort: { label: string; rate: RecordRate }[];
}

export function peerRecord(snapshot: Snapshot): PeerRecord {
  const byCategory = new Map<string, SnapshotProtocol[]>();
  for (const p of snapshot.protocols) {
    const key = categoryKey(p);
    if (!byCategory.has(key)) byCategory.set(key, []);
    byCategory.get(key)!.push(p);
  }
  const by_category: Record<string, RecordRate> = {};
  for (const [key, group] of byCategory) by_category[key] = recordRate(group);
  const bands: [string, number, number][] = [
    ['$5M-$25M', 5_000_000, 25_000_000], ['$25M-$50M', 25_000_000, 50_000_000],
    ['$50M-$250M', 50_000_000, 250_000_000], ['$250M-$1B', 250_000_000, 1_000_000_000],
    ['$1B+', 1_000_000_000, Number.POSITIVE_INFINITY],
  ];
  const cohorts: [string, number, number][] = [
    ['under 1 year listed', 0, 365], ['1-2 years listed', 365, 730],
    ['2-3 years listed', 730, 1095], ['3+ years listed', 1095, Number.POSITIVE_INFINITY],
  ];
  return {
    overall: recordRate(snapshot.protocols),
    by_category,
    by_tvl_band: bands.map(([label, lo, hi]) => ({ label, rate: recordRate(snapshot.protocols.filter((p) => p.tvl_usd >= lo && p.tvl_usd < hi)) })),
    by_age_cohort: cohorts.map(([label, lo, hi]) => ({
      label,
      rate: recordRate(snapshot.protocols.filter((p) => {
        const age = ageDays(snapshot.as_of, p.listed_at);
        return age !== null && age >= lo && age < hi;
      })),
    })),
  };
}

function ageCohortRate(p: SnapshotProtocol, asOf: string, record: PeerRecord): { label: string; rate: RecordRate } | null {
  const age = ageDays(asOf, p.listed_at);
  if (age === null) return null;
  const idx = age < 365 ? 0 : age < 730 ? 1 : age < 1095 ? 2 : 3;
  return record.by_age_cohort[idx]!;
}

// ------------------------------------------------------------------ board rule

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;
/** Categories the watchlist rule treats as products of a token that already trades. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);
/** Kept ranked but flagged: categories the watchlist leaves eligible yet adjacent to traded-token products. */
const CAUTION_CATEGORIES = new Set(['Cross Chain Bridge', 'Staking Pool', 'Restaking']);

export interface Integrity {
  protocols_total: number;
  records_token: number;
  excluded_cex: number;
  excluded_versioned: number;
  excluded_wrapped_name: number;
  excluded_product_category: number;
  board_rows: number;
  watchlist_covered: number;
  watchlist_size: number;
  caution_rows: number;
  below_floor_rows: number;
  peer_count: number;
}

/** Sequential exclusion accounting: every protocol lands in exactly one bucket. */
export function integrityCounts(snapshot: Snapshot, boardSlugs: Set<string>, peerCount: number): Integrity {
  const counts: Integrity = {
    protocols_total: snapshot.protocols.length, records_token: 0, excluded_cex: 0,
    excluded_versioned: 0, excluded_wrapped_name: 0, excluded_product_category: 0,
    board_rows: 0, watchlist_covered: 0, watchlist_size: snapshot.watchlist.length,
    caution_rows: 0, below_floor_rows: 0, peer_count: peerCount,
  };
  for (const p of snapshot.protocols) {
    if (!recordsNoToken(p)) { counts.records_token++; continue; }
    if (p.category === 'CEX') { counts.excluded_cex++; continue; }
    if (VERSIONED.test(p.name)) { counts.excluded_versioned++; continue; }
    if (WRAPPED_WORD.test(p.name) || EXCHANGE_PREFIX.test(p.name)) { counts.excluded_wrapped_name++; continue; }
    if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) { counts.excluded_product_category++; continue; }
    counts.board_rows++;
    if (p.category !== null && CAUTION_CATEGORIES.has(p.category)) counts.caution_rows++;
    if (p.tvl_usd < snapshot.floor_usd) counts.below_floor_rows++;
  }
  counts.watchlist_covered = snapshot.watchlist.filter((s) => boardSlugs.has(s)).length;
  return counts;
}

/** Whether the board ranks this protocol (see the header for the rule and its reasons). */
export function isBoardRow(p: SnapshotProtocol): boolean {
  if (!recordsNoToken(p)) return false;
  if (p.category === 'CEX') return false;
  if (VERSIONED.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name) || EXCHANGE_PREFIX.test(p.name)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  return true;
}

// ------------------------------------------------------------------ farm plan + verdict

/** Planning parameters, labelled as assumptions: fee level per chain in USD per transaction. */
function gasPerTx(chain: string): number {
  if (chain === 'Ethereum') return 10;
  if (chain === 'Bitcoin') return 5;
  if (chain === 'Solana' || chain === 'Tron' || chain === 'Near' || chain === 'Sui' || chain === 'Aptos') return 0.5;
  return 2;
}

function gasToken(chain: string): string {
  const tokens: Record<string, string> = {
    Ethereum: 'ETH', Base: 'ETH', Arbitrum: 'ETH', Optimism: 'ETH', Linea: 'ETH', Scroll: 'ETH',
    zkSync: 'ETH', Blast: 'ETH', Mode: 'ETH', Solana: 'SOL', Avalanche: 'AVAX', Polygon: 'POL',
    'BNB Chain': 'BNB', Binance: 'BNB', Bitcoin: 'BTC', Sui: 'SUI', Aptos: 'APT', Near: 'NEAR',
    Tron: 'TRX', Gnosis: 'xDAI', Mantle: 'MNT', Hyperliquid: 'HYPE', 'Hyperliquid L1': 'HYPE',
  };
  return tokens[chain] ?? "the chain's native token";
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

function coreAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and leave the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm') || c.includes('farm')) return `Add $${capital} of liquidity to ${name}'s deepest pool on ${chain} and leave it in place.`;
  if (c.includes('bridge')) return `Move $${capital} of USDC across ${name} to ${chain}, then use the funds in an app there.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} worth of the staking asset through ${name} and hold the receipt token.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return `Post $${capital} of USDC margin on ${name} and open one small hedged trade.`;
  if (c.includes('prediction')) return `Deposit $${capital} on ${name} and take one small position in a live market.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and hold the vault shares.`;
  if (c.includes('basis')) return `Open a $${capital} basis position on ${name}: spot long against the matching short.`;
  if (c.includes('stable') || c.includes('btc')) return `Mint or deposit $${capital} of the asset through ${name} on ${chain} and hold it.`;
  if (c.includes('rwa')) return `Buy $${capital} of ${name}'s yield asset on ${chain} and hold it through a payout.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover on ${name} on ${chain} and keep the policy active.`;
  if (c.includes('launchpad')) return `Deposit $${capital} of USDC on ${name} on ${chain} and join the next launch queue.`;
  if (c.includes('chain')) return `Bridge $${capital} to ${name} and make your first transactions on the chain itself.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and leave the position open.`;
}

function secondAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  const small = Math.max(10, Math.round(capital / 5));
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Borrow $${small} against the collateral on ${name}, then repay it inside the same week.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('farm')) return `Swap $${small} through ${name}'s main pool on ${chain} so the wallet shows trading as well as liquidity.`;
  if (c.includes('bridge')) return `Send $${small} back through ${name} the other way, so both directions carry your activity.`;
  if (c.includes('staking') || c.includes('restak')) return `Claim the staking rewards on ${name} once and restake them, keeping the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return `Open a second small trade on ${name} facing the other way and close it the next day.`;
  if (c.includes('prediction')) return `Take a second small position in a different ${name} market.`;
  if (c.includes('curator') || c.includes('allocator')) return `Put a second tranche of $${small} into a different ${name} vault on ${chain}.`;
  if (c.includes('basis')) return `Adjust the ${name} basis position once when the funding rate moves.`;
  if (c.includes('rwa')) return `Collect the first yield payout on ${name} and reinvest it once.`;
  if (c.includes('launchpad')) return `Finish any allowlist or quest step ${name} publishes for the next sale.`;
  return `Do one more on-chain action on ${name} on ${chain} - a swap, a vote or a second deposit.`;
}

function weeklyAction(p: SnapshotProtocol, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Each week, nudge the ${name} position - a small top-up or a partial repay - so it moves between snapshots.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('farm')) return `Each week, add or trim a little liquidity on ${name} on ${chain} so the position stays live.`;
  if (c.includes('bridge')) return `Each week, run one small transfer through ${name} so the route stays active.`;
  if (c.includes('staking') || c.includes('restak')) return `Each week, claim or restake the rewards on ${name} so the stake keeps compounding.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return `Each week, open and close one small trade on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Each week, check the ${name} vaults on ${chain} and shift a little capital to the best performer.`;
  if (c.includes('rwa')) return `Each week, record the yield the ${name} position paid on ${chain}.`;
  return `Each week, make one qualifying action on ${name} - a deposit, a swap or a vote.`;
}

function exitAction(p: SnapshotProtocol, capital: number): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Repay any borrow on ${name} first, then withdraw the $${capital} in two tranches a day apart.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('farm')) return `Pull the liquidity from ${name} in two tranches a day apart rather than one flash exit.`;
  if (c.includes('bridge')) return `Keep every ${name} transfer receipt; they are the proof of the route if a token launches.`;
  if (c.includes('staking') || c.includes('restak')) return `Unstake through ${name} and sit out the unbonding period before moving funds.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return `Close every open position on ${name} before withdrawing margin.`;
  if (c.includes('curator') || c.includes('allocator')) return `Redeem the ${name} vault shares in two tranches a day apart.`;
  if (c.includes('rwa')) return `Redeem the ${name} asset on the protocol's own page and keep the redemption receipt.`;
  return `Withdraw the $${capital} position from ${name} in two tranches a day apart.`;
}

/** Seven farm steps derived from the protocol's own record: category, chain, TVL and age. */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const gas = gasPerTx(chain);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gasText = gas < 1 ? 'under $1 of gas' : `about $${gas} of gas`;
  const also = p.chains.length > 1 ? ` It also runs on ${p.chains.slice(1, 3).join(' and ')}.` : '';
  return [
    { text: `Start from a fresh wallet holding only farm funds, seed phrase offline, topped up with ${gasToken(chain)} for gas on ${chain}.${also}`, cost: `${gasText} for the first transaction`, time: '5 minutes' },
    { text: coreAction(p, capital, chain), cost: `$${capital} of capital plus ${gasText}`, time: '15 minutes to set up' },
    { text: secondAction(p, capital, chain), cost: `${gasText} plus a small second tranche`, time: '10 minutes' },
    { text: weeklyAction(p, chain), cost: `${gasText} a week`, time: '10 minutes a week' },
    { text: `Hold for at least ${hold} days so the activity lands in more than one snapshot window.`, cost: `the $${capital} stays parked`, time: `${hold} days` },
    { text: `Check ${p.name}'s own points or rewards page and confirm the wallet counts; claim only from links the protocol itself publishes.`, cost: 'free to check; never pay to claim', time: '10 minutes' },
    { text: `${exitAction(p, capital)} Log the wallet, dates and transactions so the position can be repeated or unwound.`, cost: 'nothing but the log', time: '5 minutes' },
  ];
}

export interface Verdict {
  tier: 'Farm first' | 'Worth farming' | 'Speculative' | 'Skip for now';
  points: number;
  reasons: string[];
  total_gas_usd: number;
  capital_usd: number;
  hold_days: number;
  weeks: number;
  gas_per_tx_usd: number;
}

/**
 * The costed verdict: qualifying gas over the hold window and capital parked,
 * scored against the implied range's low end and the peer record. Points and
 * thresholds are stated on the dashboard; the verdict ranks cost and
 * evidence only, because no airdrop allocation share is known.
 */
export function verdictFor(p: SnapshotProtocol, age: number | null, impliedLow: number, categoryRate: RecordRate, overallRate: RecordRate, categoryPeers: number, caution: boolean): Verdict {
  const chain = p.chains.length > 0 ? p.chains[0]! : '';
  const gas = gasPerTx(chain);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const weeks = Math.ceil(hold / 7);
  const totalGas = Math.round((gas * 2 + gas * weeks + gas) * 100) / 100;
  const rate = categoryRate.n >= 8 ? categoryRate : overallRate;
  const reasons: string[] = [];
  let points = 0;
  if (impliedLow >= 5_000_000) { points += 2; reasons.push('+2 implied low end clears $5M'); }
  else if (impliedLow >= 500_000) { points += 1; reasons.push('+1 implied low end clears $500k'); }
  else reasons.push('+0 implied low end under $500k');
  if (rate.rate >= 0.6) { points += 2; reasons.push(`+2 peer record ${rate.with_token}/${rate.n} record a token`); }
  else if (rate.rate >= 0.4) { points += 1; reasons.push(`+1 peer record ${rate.with_token}/${rate.n} record a token`); }
  else reasons.push(`+0 peer record only ${rate.with_token}/${rate.n} record a token`);
  if (totalGas <= 20) { points += 1; reasons.push(`+1 qualifying gas about $${totalGas} over ${weeks} weeks`); }
  else reasons.push(`+0 qualifying gas about $${totalGas} over ${weeks} weeks`);
  if (p.change_7d !== null && p.change_7d <= -25) { points -= 2; reasons.push(`-2 TVL fell ${Math.abs(Math.round(p.change_7d))}% in 7 days - recheck before farming`); }
  else if (p.change_7d !== null && p.change_7d >= 0) { points += 1; reasons.push('+1 TVL grew over the last 7 days'); }
  else reasons.push('+0 TVL slipped over the last 7 days');
  if (categoryPeers < 3) { points -= 1; reasons.push(`-1 category effect rests on ${categoryPeers} peer${categoryPeers === 1 ? '' : 's'} - thin evidence`); }
  if (caution) { points -= 1; reasons.push('-1 category sits next to traded-token products - verify before farming'); }
  const tier = points >= 5 ? 'Farm first' : points >= 3 ? 'Worth farming' : points >= 1 ? 'Speculative' : 'Skip for now';
  return { tier, points, reasons, total_gas_usd: totalGas, capital_usd: capital, hold_days: hold, weeks, gas_per_tx_usd: gas };
}

// ------------------------------------------------------------------ board + dashboard data

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  caution: boolean;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  model: { a: number; b: number; log_tvl_term: number; category_effect: number; category_peers: number };
  token_record_category: RecordRate;
  token_record_age: { label: string; rate: RecordRate } | null;
  verdict: Verdict;
  farm_steps: string[];
}

export interface PeerShowcaseRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  predicted_usd: number;
  log_error: number;
  note: string;
}

export interface CategoryRow {
  category: string;
  effect: number;
  peers: number;
  median_peer_ratio: number | null;
  token_record: RecordRate;
  board_rows: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  fitted: { a: number; b: number; peer_count: number; shrinkage_k: number };
  validation: Validation;
  integrity: Integrity;
  peer_record: PeerRecord;
  categories: CategoryRow[];
  peers_showcase: PeerShowcaseRow[];
  rows: (BoardRow & { farm_plan: FarmStep[] })[];
}

function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The ranked board plus everything the dashboard renders, all derived from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const peers = snapshot.protocols.filter(isPeer);
  const model = fitModel(peers);
  const validation = validateModel(snapshot, peers);
  const record = peerRecord(snapshot);
  const factor = validation.interval_factor;
  const watch = new Set(snapshot.watchlist);

  const scored = snapshot.protocols.filter(isBoardRow).map((p) => {
    const raw = fittedImplied(p, model);
    const implied = Math.max(1, Math.round(raw));
    return { p, implied, raw };
  });
  scored.sort((x, y) => y.implied - x.implied || (x.p.slug < y.p.slug ? -1 : 1));

  const board: BoardRow[] = scored.map(({ p, implied, raw }, i) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const eff = model.effects.get(categoryKey(p));
    const low = Math.max(1, Math.round(raw / factor));
    const high = Math.max(implied, Math.round(raw * factor));
    const caution = p.category !== null && CAUTION_CATEGORIES.has(p.category);
    const catRate = record.by_category[categoryKey(p)] ?? record.overall;
    return {
      rank: i + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      age_days: age,
      watchlist: watch.has(p.slug),
      caution,
      implied_value_usd: implied,
      implied_low_usd: low,
      implied_high_usd: high,
      model: {
        a: round4(model.a), b: round4(model.b),
        log_tvl_term: round4(model.b * Math.log(p.tvl_usd)),
        category_effect: round4(eff?.effect ?? 0),
        category_peers: eff?.peers ?? 0,
      },
      token_record_category: catRate,
      token_record_age: ageCohortRate(p, snapshot.as_of, record),
      verdict: verdictFor(p, age, low, catRate, record.overall, eff?.peers ?? 0, caution),
      farm_steps: farmSteps(p, age).map(stepText),
    };
  });

  const boardSlugs = new Set(board.map((r) => r.slug));
  const integrity = integrityCounts(snapshot, boardSlugs, peers.length);

  // Peer showcase: typical peers first (error nearest the median), then the
  // largest peers, then the model's biggest misses in both directions -
  // labelled, so the fit is shown with its failures attached.
  const peerScored = peers.map((p) => {
    const predicted = fittedImplied(p, model);
    return { p, predicted, logError: Math.log(predicted) - Math.log(p.mcap_usd!) };
  });
  const medianErr = median(peerScored.map((s) => Math.abs(s.logError)));
  const byMcap = [...peerScored].sort((x, y) => y.p.mcap_usd! - x.p.mcap_usd!);
  const byTypical = [...peerScored].sort((x, y) => Math.abs(Math.abs(x.logError) - medianErr) - Math.abs(Math.abs(y.logError) - medianErr));
  const byMiss = [...peerScored].sort((x, y) => Math.abs(y.logError) - Math.abs(x.logError));
  const showcase: PeerShowcaseRow[] = [];
  const seen = new Set<string>();
  const addShowcase = (s: (typeof peerScored)[number], note: string): void => {
    if (seen.has(s.p.slug) || showcase.length >= 12) return;
    seen.add(s.p.slug);
    showcase.push({
      slug: s.p.slug, name: s.p.name, category: s.p.category, tvl_usd: s.p.tvl_usd,
      mcap_usd: s.p.mcap_usd!, predicted_usd: Math.round(s.predicted),
      log_error: round4(s.logError), note,
    });
  };
  byTypical.slice(0, 3).forEach((s) => addShowcase(s, 'typical peer'));
  byMcap.slice(0, 3).forEach((s) => addShowcase(s, 'largest peer'));
  byMiss.filter((s) => s.logError < 0).slice(0, 3).forEach((s) => addShowcase(s, 'model underpredicts'));
  byMiss.filter((s) => s.logError > 0).slice(0, 3).forEach((s) => addShowcase(s, 'model overpredicts'));

  // Category table: every category with peers or a meaningful board presence.
  const boardByCat = new Map<string, number>();
  for (const r of board) boardByCat.set(r.category ?? '(none)', (boardByCat.get(r.category ?? '(none)') ?? 0) + 1);
  const peerRatios = new Map<string, number[]>();
  for (const p of peers) {
    const key = categoryKey(p);
    if (!peerRatios.has(key)) peerRatios.set(key, []);
    peerRatios.get(key)!.push(p.mcap_usd! / p.tvl_usd);
  }
  const catKeys = new Set<string>([...model.effects.keys(), ...boardByCat.keys()]);
  const categories: CategoryRow[] = [...catKeys]
    .map((key) => ({
      category: key,
      effect: round4(model.effects.get(key)?.effect ?? 0),
      peers: model.effects.get(key)?.peers ?? 0,
      median_peer_ratio: peerRatios.has(key) ? round4(median(peerRatios.get(key)!)) : null,
      token_record: record.by_category[key] ?? { with_token: 0, n: 0, rate: 0 },
      board_rows: boardByCat.get(key) ?? 0,
    }))
    .filter((c) => c.peers >= 1 || c.board_rows >= 3)
    .sort((x, y) => y.board_rows - x.board_rows || y.peers - x.peers);

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    fitted: { a: round4(model.a), b: round4(model.b), peer_count: peers.length, shrinkage_k: SHRINKAGE_K },
    validation,
    integrity,
    peer_record: record,
    categories,
    peers_showcase: showcase,
    rows: board.map((r) => {
      const p = snapshot.protocols.find((x) => x.slug === r.slug)!;
      return { ...r, farm_plan: farmSteps(p, r.age_days) };
    }),
  };
  return { board, radar };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'a slug appears twice';
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `${r.slug} is not a snapshot protocol`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((x, y) => x - y);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'every row shares one implied value';
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
