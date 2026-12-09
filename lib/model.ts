// Token Radar v4 model: one sealed snapshot in, one ranked board out.
//
// Value model (fitted at run time on the 128 peers that record a token
// with a market cap): log(implied) = a + b*log(TVL) + offset(category),
// where (a, b) come from a weighted log-log line with weights
// exp(-0.06 * (ln TVL - mean ln TVL)) — the largest peers pull the line
// a little less — and offset(category) is the Huber mean (delta 1.345)
// of the category's peer residuals, shrunk by n/(n+20).
//
// Odds model: a ridge logit (lambda 10, category one-hots penalised
// 3*lambda) trained on the 442 protocols that pass the product screen.
// Its output is the cross-sectional record of how often peers like this
// one record a token in the snapshot. It is not a launch probability
// for any single protocol, and the dashboard says so wherever it shows.
//
// The board ranks the 198 screened protocols that record no token by
// expected value EV = implied x odds. board.json publishes the EV as
// implied_value_usd so the board is sorted by the number it prints;
// model-implied value and odds are carried per row beside it.
//
// Every validation figure the dashboard prints is recomputed here from
// the snapshot on each run: time-split, five-fold CV (the shuffle
// reproduces Python's random.Random order), CV repeats, walk-forward,
// leave-one-out, term ladders, placebos, interval calibration, and a
// 200-refit bootstrap for rank ranges. An independent Python
// reproduction (analysis/reproduce_gate.py) gives the same figures.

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapshotError('snapshot.json is not a JSON object');
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) {
    throw new SnapshotError('snapshot.json has no as_of date');
  }
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  }
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    }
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
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

// ------------------------------------------------------------------ basics

const DAY_MS = 86_400_000;

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export const catOf = (p: SnapshotProtocol): string => p.category ?? '(none)';
export const tokenLabel = (p: SnapshotProtocol): number => (p.gecko_id !== null || p.symbol !== null ? 1 : 0);
const lx = (p: SnapshotProtocol): number => Math.log(p.tvl_usd);
const ly = (p: SnapshotProtocol): number => Math.log(p.mcap_usd as number);

function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const medianOf = (values: number[]): number => median([...values].sort((a, b) => a - b));

// Python-compatible Mersenne Twister so CV folds match random.Random(seed).
class PythonRandom {
  private mt = new Uint32Array(624);
  private index = 625;

  constructor(seed: number) {
    // CPython seeds an int via init_by_array on its little-endian words.
    const key: number[] = [];
    let s = seed >>> 0;
    key.push(s);
    s = Math.floor(seed / 4294967296);
    if (s > 0) key.push(s >>> 0);
    this.initByArray(key);
  }

  private initGenrand(seed: number): void {
    this.mt[0] = seed >>> 0;
    for (let i = 1; i < 624; i++) {
      this.mt[i] = (Math.imul(1812433253, this.mt[i - 1]! ^ (this.mt[i - 1]! >>> 30)) + i) >>> 0;
    }
    this.index = 624;
  }

  private initByArray(key: number[]): void {
    this.initGenrand(19650218);
    let i = 1;
    let j = 0;
    const k = Math.max(624, key.length);
    for (let n = 0; n < k; n++) {
      this.mt[i] = ((this.mt[i]! ^ Math.imul(this.mt[i - 1]! ^ (this.mt[i - 1]! >>> 30), 1664525)) + key[j]! + j) >>> 0;
      i++;
      j++;
      if (i >= 624) {
        this.mt[0] = this.mt[623]!;
        i = 1;
      }
      if (j >= key.length) j = 0;
    }
    for (let n = 0; n < 623; n++) {
      this.mt[i] = ((this.mt[i]! ^ Math.imul(this.mt[i - 1]! ^ (this.mt[i - 1]! >>> 30), 1566083941)) - i) >>> 0;
      i++;
      if (i >= 624) {
        this.mt[0] = this.mt[623]!;
        i = 1;
      }
    }
    this.mt[0] = 0x80000000;
  }

  private genrand(): number {
    if (this.index >= 624) {
      const mt = this.mt;
      for (let i = 0; i < 227; i++) {
        const y = (mt[i]! & 0x80000000) | (mt[i + 1]! & 0x7fffffff);
        mt[i] = (mt[i + 397]! ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0)) >>> 0;
      }
      for (let i = 227; i < 623; i++) {
        const y = (mt[i]! & 0x80000000) | (mt[i + 1]! & 0x7fffffff);
        mt[i] = (mt[i - 227]! ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0)) >>> 0;
      }
      const y = (mt[623]! & 0x80000000) | (mt[0]! & 0x7fffffff);
      mt[623] = (mt[396]! ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0)) >>> 0;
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
    const k = n.toString(2).length;
    let r = this.genrand() >>> (32 - k);
    while (r >= n) r = this.genrand() >>> (32 - k);
    return r;
  }

  shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.randbelow(i + 1);
      const t = arr[i]!;
      arr[i] = arr[j]!;
      arr[j] = t;
    }
    return arr;
  }
}

// Deterministic small RNG for the bootstrap (not part of any gate fold).
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ screen

const PRODUCT_CATS = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED = /\b(wrapped|staked|staking)\b/i;
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export function screenOut(p: SnapshotProtocol): boolean {
  if (PRODUCT_CATS.has(catOf(p))) return true;
  if (VERSIONED.test(p.name)) return true;
  if (WRAPPED.test(p.name)) return true;
  return EXCHANGES.some((x) => p.name.startsWith(x));
}

// ------------------------------------------------------------------ value model

interface ValueFit {
  a: number;
  b: number;
  offsets: Map<string, number>;
  predictLog: (p: SnapshotProtocol) => number;
}

function fitLine(train: SnapshotProtocol[], alpha: number): { a: number; b: number } {
  const n = train.length;
  let mx = 0;
  for (const p of train) mx += lx(p);
  mx /= n;
  // Weighted least squares of ly on [1, lx] with w = exp(alpha*(lx-mx)).
  let sw = 0;
  let swx = 0;
  let swy = 0;
  let swxx = 0;
  let swxy = 0;
  for (const p of train) {
    const x = lx(p);
    const y = ly(p);
    const w = alpha === 0 ? 1 : Math.exp(alpha * (x - mx));
    sw += w;
    swx += w * x;
    swy += w * y;
    swxx += w * x * x;
    swxy += w * x * y;
  }
  const det = sw * swxx - swx * swx;
  const a = (swy * swxx - swx * swxy) / det;
  const b = (sw * swxy - swx * swy) / det;
  return { a, b };
}

function huberCenter(values: number[], delta = 1.345): number {
  let m = medianOf(values);
  for (let iter = 0; iter < 30; iter++) {
    const absDev = values.map((v) => Math.abs(v - m)).sort((a, b) => a - b);
    const s = 1.4826 * median(absDev) + 1e-9;
    let sw = 0;
    let swv = 0;
    for (const v of values) {
      const u = (v - m) / (delta * s);
      const au = Math.abs(u);
      const w = au <= 1 ? 1 : 1 / Math.max(au, 1e-9);
      sw += w;
      swv += w * v;
    }
    const nm = swv / sw;
    if (Math.abs(nm - m) < 1e-12) {
      m = nm;
      break;
    }
    m = nm;
  }
  return m;
}

type ValueKind = 'winner' | 'bench' | 'line' | 'lineWols' | 'flat' | 'v1' | 'plusGrowth' | 'plusAge' | 'plusChains';

function fitValue(train: SnapshotProtocol[], kind: ValueKind, asOf: string): ValueFit {
  if (kind === 'flat') {
    return { a: 0, b: 0, offsets: new Map(), predictLog: (p) => Math.log(0.25 * p.tvl_usd) };
  }
  if (kind === 'v1') {
    const catMult: Record<string, number> = {
      Bridge: 0.85, 'Canonical Bridge': 0.85, 'Cross Chain Bridge': 0.85, 'Liquid Staking': 0.85,
      'Liquid Restaking': 0.85, 'Restaked BTC': 0.85, 'Staking Pool': 0.85, Restaking: 0.85, RWA: 0.9, Chain: 0.9,
    };
    return {
      a: 0,
      b: 0,
      offsets: new Map(),
      predictLog: (p) => {
        const chg = Math.max(-60, Math.min(120, p.change_7d ?? 0));
        const growth = 1 + (chg / 100) * 0.5;
        const age = ageDays(asOf, p.listed_at) ?? 365;
        const maturity = 0.6 + 0.4 * (Math.min(age, 1095) / 1095);
        const chain = 0.9 + 0.2 * (Math.min(p.chains.length, 10) / 10);
        return Math.log(p.tvl_usd * 0.25 * growth * maturity * chain * (catMult[p.category ?? ''] ?? 1));
      },
    };
  }
  const alpha = kind === 'winner' || kind === 'lineWols' ? -0.06 : 0;
  const { a, b } = fitLine(train, alpha);
  if (kind === 'line' || kind === 'lineWols') {
    return { a, b, offsets: new Map(), predictLog: (p) => a + b * lx(p) };
  }
  let beta = 0;
  let fmu = 0;
  let fsd = 1;
  const feat = (p: SnapshotProtocol): number => {
    if (kind === 'plusGrowth') return Math.max(-1, Math.min(3, p.change_7d ?? 0));
    if (kind === 'plusAge') return Math.log1p(ageDays(asOf, p.listed_at) ?? 365);
    return Math.log1p(p.chains.length);
  };
  const byCat = new Map<string, number[]>();
  if (kind === 'plusGrowth' || kind === 'plusAge' || kind === 'plusChains') {
    const fs = train.map(feat);
    fmu = fs.reduce((s, v) => s + v, 0) / fs.length;
    const varSum = fs.reduce((s, v) => s + (v - fmu) * (v - fmu), 0) / fs.length;
    fsd = Math.sqrt(varSum) || 1;
    let num = 0;
    let den = 0;
    train.forEach((p, i) => {
      const z = (fs[i]! - fmu) / fsd;
      const r = ly(p) - (a + b * lx(p));
      num += z * r;
      den += z * z;
    });
    beta = num / (den + 10);
    train.forEach((p, i) => {
      const z = (fs[i]! - fmu) / fsd;
      const r = ly(p) - (a + b * lx(p)) - beta * z;
      const c = catOf(p);
      if (!byCat.has(c)) byCat.set(c, []);
      byCat.get(c)!.push(r);
    });
  } else {
    for (const p of train) {
      const c = catOf(p);
      if (!byCat.has(c)) byCat.set(c, []);
      byCat.get(c)!.push(ly(p) - (a + b * lx(p)));
    }
  }
  const offsets = new Map<string, number>();
  for (const [c, v] of byCat) {
    const n = v.length;
    if (kind === 'winner') offsets.set(c, huberCenter(v) * (n / (n + 20)));
    else offsets.set(c, v.reduce((s, x) => s + x, 0) / (n + 20));
  }
  return {
    a,
    b,
    offsets,
    predictLog: (p) => {
      let base = a + b * lx(p) + (offsets.get(catOf(p)) ?? 0);
      if (kind === 'plusGrowth' || kind === 'plusAge' || kind === 'plusChains') {
        base += beta * ((feat(p) - fmu) / fsd);
      }
      return base;
    },
  };
}

// ------------------------------------------------------------------ odds model

const CHAINS8 = ['Ethereum', 'Solana', 'Bitcoin', 'Base', 'Arbitrum', 'BSC', 'Polygon', 'Avalanche'];

interface OddsFit {
  predict: (p: SnapshotProtocol) => number;
  medAge: number;
  center: number;
  cats: string[];
  mu: number[];
  sd: number[];
  beta: number[];
  nBase: number;
  groups: string[];
}

function designRow(p: SnapshotProtocol, asOf: string, medAge: number, center: number, cats: string[], groups: string[]): number[] {
  const row: number[] = [1];
  if (groups.includes('size')) {
    const z = lx(p) - center;
    row.push(z, z * z);
    for (const [lo, hi] of [[-99, -1.5], [-1.5, -0.5], [-0.5, 0.5], [0.5, 1.5]] as const) {
      row.push(z >= lo && z < hi ? 1 : 0);
    }
  }
  if (groups.includes('age')) {
    const age = ageDays(asOf, p.listed_at);
    row.push(Math.log1p(age ?? medAge));
    row.push(age === null ? 1 : 0);
    row.push((age ?? 0) >= 730 ? 1 : 0);
    row.push((age ?? 0) >= 1825 ? 1 : 0);
  }
  if (groups.includes('chain')) {
    row.push(Math.log1p(p.chains.length));
    row.push(Math.max(-1, Math.min(3, p.change_7d ?? 0)));
    for (const ch of CHAINS8) row.push(p.chains.includes(ch) ? 1 : 0);
    row.push(p.chains.length >= 5 ? 1 : 0);
    row.push(p.chains.length === 1 ? 1 : 0);
  }
  if (groups.includes('cat')) {
    for (const c of cats) row.push(catOf(p) === c ? 1 : 0);
  }
  return row;
}

function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[piv]![col]!)) piv = r;
    if (piv !== col) {
      const t = M[col]!;
      M[col] = M[piv]!;
      M[piv] = t;
    }
    const d = M[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const f = M[r]![col]! / d;
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r]![c]! -= f * M[col]![c]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r]![n]!;
    for (let c = r + 1; c < n; c++) s -= M[r]![c]! * x[c]!;
    x[r] = s / M[r]![r]!;
  }
  return x;
}

const FULL_GROUPS = ['size', 'age', 'chain', 'cat'];

function fitOdds(
  train: SnapshotProtocol[],
  asOf: string,
  groups: string[] = FULL_GROUPS,
  fixed?: { cats: string[]; beta0?: number[] },
): OddsFit {
  const ages = train.map((p) => ageDays(asOf, p.listed_at)).filter((v): v is number => v !== null);
  const medAge = ages.length ? medianOf(ages) : 365;
  const center = train.reduce((s, p) => s + lx(p), 0) / train.length;
  const cats = fixed?.cats ?? [...new Set(train.map(catOf))].sort();
  const X = train.map((p) => designRow(p, asOf, medAge, center, cats, groups));
  const d = X[0]!.length;
  const nBase = groups.includes('cat') ? d - cats.length : d;
  const mu = new Array<number>(d).fill(0);
  const sd = new Array<number>(d).fill(0);
  for (const row of X) for (let j = 0; j < d; j++) mu[j]! += row[j]!;
  for (let j = 0; j < d; j++) mu[j]! /= X.length;
  for (const row of X) for (let j = 0; j < d; j++) sd[j]! += (row[j]! - mu[j]!) ** 2;
  for (let j = 0; j < d; j++) {
    sd[j] = Math.sqrt(sd[j]! / X.length);
    if (sd[j] === 0) sd[j] = 1;
  }
  mu[0] = 0;
  sd[0] = 1;
  const Xs = X.map((row) => row.map((v, j) => (v - mu[j]!) / sd[j]!));
  const y = train.map(tokenLabel);
  const lam = 10;
  const pen = new Array<number>(d).fill(lam);
  pen[0] = 0;
  for (let j = nBase; j < d; j++) pen[j] = lam * 3;
  let beta = fixed?.beta0 && fixed.beta0.length === d ? [...fixed.beta0] : new Array<number>(d).fill(0);
  for (let iter = 0; iter < 120; iter++) {
    const g = new Array<number>(d).fill(0);
    const H: number[][] = Array.from({ length: d }, () => new Array<number>(d).fill(0));
    for (let i = 0; i < Xs.length; i++) {
      const row = Xs[i]!;
      let eta = 0;
      for (let j = 0; j < d; j++) eta += row[j]! * beta[j]!;
      const pr = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, eta))));
      const w = Math.max(pr * (1 - pr), 1e-9);
      const resid = y[i]! - pr;
      for (let j = 0; j < d; j++) {
        g[j]! += row[j]! * resid;
        const wrj = w * row[j]!;
        for (let k2 = j; k2 < d; k2++) H[j]![k2]! += wrj * row[k2]!;
      }
    }
    for (let j = 0; j < d; j++) {
      g[j]! -= pen[j]! * beta[j]!;
      H[j]![j]! += pen[j]! + 1e-9;
      for (let k2 = j + 1; k2 < d; k2++) H[k2]![j] = H[j]![k2]!;
    }
    const step = solveLinear(H, g);
    let maxStep = 0;
    for (let j = 0; j < d; j++) {
      beta[j]! += step[j]!;
      maxStep = Math.max(maxStep, Math.abs(step[j]!));
    }
    if (maxStep < 1e-9) break;
  }
  const predict = (p: SnapshotProtocol): number => {
    const row = designRow(p, asOf, medAge, center, cats, groups);
    let eta = 0;
    for (let j = 0; j < d; j++) eta += ((row[j]! - mu[j]!) / sd[j]!) * beta[j]!;
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, eta))));
  };
  return { predict, medAge, center, cats, mu, sd, beta, nBase, groups };
}

function fitCatPrior(train: SnapshotProtocol[], priorN = 10): (p: SnapshotProtocol) => number {
  const prior = train.reduce((s, p) => s + tokenLabel(p), 0) / train.length;
  const n = new Map<string, number>();
  const w = new Map<string, number>();
  for (const p of train) {
    const c = catOf(p);
    n.set(c, (n.get(c) ?? 0) + 1);
    if (tokenLabel(p)) w.set(c, (w.get(c) ?? 0) + 1);
  }
  return (p) => ((w.get(catOf(p)) ?? 0) + priorN * prior) / ((n.get(catOf(p)) ?? 0) + priorN);
}

// ------------------------------------------------------------------ protocols

type Split = { train: number[]; test: number[] };

function cvSplits(n: number, seed: number): Split[] {
  const order = new PythonRandom(seed).shuffle(Array.from({ length: n }, (_, i) => i));
  const folds = [0, 1, 2, 3, 4].map((f) => order.filter((_, i) => i % 5 === f));
  return folds.map((test, fi) => ({
    train: folds.filter((_, j) => j !== fi).flat(),
    test,
  }));
}

function timeSplit(rows: SnapshotProtocol[]): Split[] {
  const dated = rows.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const half = Math.floor(dated.length / 2);
  const pos = new Map(rows.map((p, i) => [p, i] as const));
  return [{
    train: dated.slice(0, half).map((p) => pos.get(p)!),
    test: dated.slice(half).map((p) => pos.get(p)!),
  }];
}

interface ValueScores {
  time: number;
  cv11: number;
  repeats: number;
  wf: number;
  loo: number;
}

function valueScores(peers: SnapshotProtocol[], kind: ValueKind, asOf: string): ValueScores {
  const medErr = (splits: Split[]): number => {
    const errs: number[] = [];
    for (const s of splits) {
      const fit = fitValue(s.train.map((i) => peers[i]!), kind, asOf);
      for (const i of s.test) errs.push(Math.abs(fit.predictLog(peers[i]!) - ly(peers[i]!)));
    }
    return medianOf(errs);
  };
  const reps = [1, 2, 3, 4, 5].map((seed) => medErr(cvSplits(peers.length, seed)));
  const dated = peers.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const wfErrs: number[] = [];
  for (const cut of [0.5, 0.75]) {
    const tr = dated.slice(0, Math.floor(dated.length * cut));
    const te = cut === 0.5 ? dated.slice(Math.floor(dated.length * 0.5), Math.floor(dated.length * 0.75)) : dated.slice(Math.floor(dated.length * 0.75));
    const fit = fitValue(tr, kind, asOf);
    for (const p of te) wfErrs.push(Math.abs(fit.predictLog(p) - ly(p)));
  }
  const looErrs: number[] = [];
  for (let i = 0; i < peers.length; i++) {
    const fit = fitValue(peers.filter((_, j) => j !== i), kind, asOf);
    looErrs.push(Math.abs(fit.predictLog(peers[i]!) - ly(peers[i]!)));
  }
  return {
    time: medErr(timeSplit(peers)),
    cv11: medErr(cvSplits(peers.length, 11)),
    repeats: medianOf(reps),
    wf: medianOf(wfErrs),
    loo: medianOf(looErrs),
  };
}

interface OddsScores {
  time: { auc: number; brier: number };
  cv11: { auc: number; brier: number };
  repAuc: number;
  repBrier: number;
}

function aucScore(probs: number[], labels: number[]): number {
  const pairs = probs.map((p, i) => [p, labels[i]!] as const).sort((a, b) => a[0] - b[0]);
  const ranks = new Array<number>(pairs.length).fill(0);
  let i = 0;
  while (i < pairs.length) {
    let j = i;
    while (j + 1 < pairs.length && pairs[j + 1]![0] === pairs[i]![0]) j++;
    const mid = (i + j) / 2 + 1;
    for (let t = i; t <= j; t++) ranks[t] = mid;
    i = j + 1;
  }
  const pos = labels.reduce((s, v) => s + v, 0);
  const neg = labels.length - pos;
  let sp = 0;
  pairs.forEach(([, l], idx) => {
    if (l === 1) sp += ranks[idx]!;
  });
  return (sp - (pos * (pos + 1)) / 2) / (pos * neg);
}

function oddsEval(
  rows: SnapshotProtocol[],
  splits: Split[],
  fitFn: (train: SnapshotProtocol[]) => (p: SnapshotProtocol) => number,
): { auc: number; brier: number } {
  const held = new Map<number, number>();
  for (const s of splits) {
    const predict = fitFn(s.train.map((i) => rows[i]!));
    for (const i of s.test) held.set(i, predict(rows[i]!));
  }
  const order = [...held.keys()].sort((a, b) => a - b);
  const probs = order.map((i) => Math.min(Math.max(held.get(i)!, 1e-9), 1 - 1e-9));
  const labels = order.map((i) => tokenLabel(rows[i]!));
  return {
    auc: aucScore(probs, labels),
    brier: probs.reduce((s, p, i) => s + (p - labels[i]!) ** 2, 0) / labels.length,
  };
}

function oddsScores(
  rows: SnapshotProtocol[],
  asOf: string,
  fitFn: (train: SnapshotProtocol[]) => (p: SnapshotProtocol) => number,
): OddsScores {
  const reps = [1, 2, 3, 4, 5].map((seed) => oddsEval(rows, cvSplits(rows.length, seed), fitFn));
  return {
    time: oddsEval(rows, timeSplit(rows), fitFn),
    cv11: oddsEval(rows, cvSplits(rows.length, 11), fitFn),
    repAuc: medianOf(reps.map((r) => r.auc)),
    repBrier: medianOf(reps.map((r) => r.brier)),
  };
}

// ------------------------------------------------------------------ farm plans

/** Planning assumption: gas per transaction in USD, by chain. Printed on the dashboard as an assumption. */
export const GAS_USD: Record<string, number> = {
  Ethereum: 8, Base: 0.4, Arbitrum: 0.6, Optimism: 0.4, Polygon: 0.05, BSC: 0.3,
  Solana: 0.05, Avalanche: 0.2, Bitcoin: 4, Blast: 0.3, Scroll: 0.3, Linea: 0.4,
  Hyperliquid: 0.2, Berachain: 0.2, Sui: 0.05, Aptos: 0.05, Sei: 0.1, Mantle: 0.1,
};
const GAS_DEFAULT = 1.5;
export const CARRY_RATE = 0.045; // T-bill style carry on plan capital, per year
/** Planning assumption: farmers collectively deploy this share of a protocol's TVL. */
export const FARM_CAPITAL_SHARE = 0.15;

export interface FarmPlan {
  steps: string[];
  step_hours: number[];
  hours: number;
  horizon_days: number;
  gas_usd: number;
  tx_count: number;
  chain: string;
}

function holdDays(age: number | null, tvl: number): number {
  if (age !== null && age < 180) return 84;
  if (age !== null && age < 365) return 60;
  if (tvl >= 1e9) return 45;
  return 30;
}

function actionStep(p: SnapshotProtocol, chain: string): { text: string; hours: number; tx: number } {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return { text: `Supply the plan capital in USDC to ${name} on ${chain}, then borrow a small amount against it so both sides of the market record your wallet.`, hours: 0.5, tx: 2 };
  }
  if (c.includes('dex') || c.includes('liquidity')) {
    return { text: `Add the plan capital as liquidity to ${name}'s deepest pool on ${chain} and make one swap through the same pool.`, hours: 0.5, tx: 2 };
  }
  if (c.includes('curator') || c.includes('allocator') || c.includes('yield') || c.includes('leveraged')) {
    return { text: `Deposit the plan capital into a ${name} vault on ${chain} and keep the vault shares in the farming wallet.`, hours: 0.4, tx: 1 };
  }
  if (c.includes('derivative') || c.includes('options') || c.includes('basis')) {
    return { text: `Deposit the plan capital as margin on ${name} and open one small hedged position, then close it after a day.`, hours: 0.6, tx: 3 };
  }
  if (c.includes('prediction')) {
    return { text: `Fund the plan capital on ${name} and take one small position in a liquid market.`, hours: 0.4, tx: 2 };
  }
  if (c.includes('rwa')) {
    return { text: `Mint or buy the plan capital of ${name}'s yield asset on ${chain} and hold it in the farming wallet.`, hours: 0.4, tx: 1 };
  }
  if (c.includes('stable') || c.includes('payments')) {
    return { text: `Mint or deposit the plan capital of the stable asset through ${name} on ${chain} and make one transfer with it.`, hours: 0.4, tx: 2 };
  }
  if (c.includes('nft') || c.includes('launchpad') || c.includes('token locker')) {
    return { text: `Use ${name} once with the plan capital on ${chain}: list, lock or bid a small amount so the wallet is on record.`, hours: 0.5, tx: 2 };
  }
  if (c.includes('privacy') || c.includes('ai') || c.includes('index') || c.includes('dor')) {
    return { text: `Deposit the plan capital into ${name} on ${chain} through its main product flow and keep the position open.`, hours: 0.4, tx: 1 };
  }
  return { text: `Deposit the plan capital in USDC into ${name} on ${chain} through its main product flow and keep the position open.`, hours: 0.4, tx: 1 };
}

export function farmPlan(p: SnapshotProtocol, asOf: string): FarmPlan {
  const chain = p.chains[0] ?? 'its main chain';
  const gasPerTx = GAS_USD[chain] ?? GAS_DEFAULT;
  const age = ageDays(asOf, p.listed_at);
  const horizon = holdDays(age, p.tvl_usd);
  const weeks = Math.max(2, Math.round(horizon / 7));
  const action = actionStep(p, chain);
  const raw: { text: string; hours: number; tx: number }[] = [
    { text: `Create a fresh wallet for this farm only, fund it on ${chain}, and keep the seed phrase offline.`, hours: 0.3, tx: 1 },
    action,
    { text: `Make one qualifying action each week for ${weeks} weeks: a top-up deposit, a swap, a borrow or a vote on ${p.name}.`, hours: 0.2 * weeks, tx: weeks },
    { text: `Hold the position for ${horizon} days so the activity spans more than one snapshot window.`, hours: 0.1, tx: 0 },
    { text: `Once a month, open ${p.name}'s own points or rewards page from its official site and check the wallet is credited.`, hours: 0.2, tx: 0 },
  ];
  if (p.chains.length >= 3) {
    raw.push({ text: `Repeat one qualifying action on a second chain ${p.name} supports (${p.chains[1]}) so the record is not single-chain.`, hours: 0.3, tx: 1 });
  }
  if ((p.change_7d ?? 0) > 0.05) {
    raw.push({ text: `TVL is rising this week; add one extra qualifying action while momentum lasts, without raising the plan capital.`, hours: 0.2, tx: 1 });
  }
  raw.push(
    { text: `Claim only from links ${p.name} itself publishes; never pay a fee or sign an approval to claim.`, hours: 0.2, tx: 1 },
    { text: `Log the wallet, dates, amounts and transaction hashes, then unwind the position once the claim window closes.`, hours: 0.2, tx: 1 },
  );
  const txCount = raw.reduce((s, r) => s + r.tx, 0);
  const hours = raw.reduce((s, r) => s + r.hours, 0);
  const gas = txCount * gasPerTx;
  const steps = raw.map((r) => {
    const cost = r.tx > 0 ? `about $${(r.tx * gasPerTx).toFixed(2)} of gas at the printed ${chain} assumption` : 'no gas';
    const time = r.hours >= 1 ? `${r.hours.toFixed(1)} hours spread over the plan` : `${Math.round(r.hours * 60)} minutes`;
    let s = `${r.text} Cost: ${cost}. Time: ${time}.`;
    if (s.length > 600) s = `${s.slice(0, 596)}...`;
    return s;
  });
  return {
    steps,
    step_hours: raw.map((r) => Math.round(r.hours * 100) / 100),
    hours: Math.round(hours * 100) / 100,
    horizon_days: horizon,
    gas_usd: Math.round(gas * 100) / 100,
    tx_count: txCount,
    chain,
  };
}

export interface EconParams {
  planCap: number;
  dropShare: number; // fraction of implied value allocated to farmers overall
  horizonDays: number;
}

export const DEFAULT_ECON: EconParams = { planCap: 5000, dropShare: 0.05, horizonDays: 0 };

/** Expected drop for this farmer, net of gas and carry, per plan hour. */
export function netPerHour(ev: number, tvl: number, plan: FarmPlan, econ: EconParams): { drop: number; gas: number; carry: number; net: number; perHour: number } {
  // Expected drop = drop share x EV x plan capital / (farmers' collective
  // capital, assumed 15% of TVL). Net/hour subtracts gas and carry.
  const horizon = econ.horizonDays > 0 ? econ.horizonDays : plan.horizon_days;
  const drop = econ.dropShare * ev * (econ.planCap / (FARM_CAPITAL_SHARE * tvl));
  const gas = plan.gas_usd;
  const carry = econ.planCap * CARRY_RATE * (horizon / 365);
  const net = drop - gas - carry;
  return { drop, gas, carry, net, perHour: net / plan.hours };
}

export function verdictFor(perHour: number): string {
  if (perHour >= 75) return 'Farm first';
  if (perHour >= 20) return 'Worth farming';
  if (perHour >= 0) return 'Speculative';
  return 'Skip for now';
}

// ------------------------------------------------------------------ board

export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model_implied_usd: number;
  odds: number;
  expected_value_usd: number;
  rank_range: [number, number];
  implied_p25_usd: number;
  implied_p75_usd: number;
  implied_p10_usd: number;
  implied_p90_usd: number;
  watchlist: boolean;
  farm_steps: string[];
  plan: { hours: number; horizon_days: number; gas_usd: number; tx_count: number; chain: string; step_hours: number[] };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  for (let i = 0; i < board.length; i++) if (board[i]!.rank !== i + 1) return `rank ${i + 1} is ${board[i]!.rank}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all rows share the same implied value: a board that ranks nothing by value is not a ranking';
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** FNV-1a checksum over rank order and EV rounded to the nearest $1,000. */
export function boardChecksum(rows: { slug: string; ev: number }[]): string {
  let h = 0x811c9dc5;
  const text = rows.map((r) => `${r.slug}:${Math.round(r.ev / 1000)}`).join(';');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

// ------------------------------------------------------------------ radar assembly

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  rows: BoardRow[];
  validation: {
    value: Record<string, ValueScores>;
    ladder: Record<string, ValueScores>;
    odds: Record<string, OddsScores>;
    oddsLadder: Record<string, OddsScores>;
    oddsBaseRate: { rate: number; brier: number };
    catPriorCv: { auc: number; brier: number };
    placeboCat: { time: number; cv11: number };
    placeboLabel: { auc: number; brier: number };
    calibration: {
      p25p75: { lo: number; hi: number; coverage: number };
      p10p90: { lo: number; hi: number; coverage: number };
      q80Factor: number;
    };
    cohorts: { band: string; n: number; tokens: number; rate: number }[];
    fit: { a: number; b: number; benchA: number; benchB: number; offsets: Record<string, number> };
    bootstrap: { refits: number; medianRangeWidth: number; topStable: number };
  };
  ledger: {
    total: number; ranked: number; watchlist: number; offlistAboveFloor: number; early: number;
    liveToken: number; setAside: number; setAsideExamples: { name: string; tvl_usd: number }[];
    oddsUniverse: number; oddsUniverseTokens: number; peers: number;
  };
  totals: { ev: number; implied: number; checksum: string };
  gas: Record<string, number>;
  gasDefault: number;
  carryRate: number;
  farmCapitalShare: number;
  defaultEcon: EconParams;
  refit: {
    peers: { tvl: number; mcap: number; cat: string }[];
    universe: { tvl: number; chg: number | null; age: number | null; chains: string[]; cat: string; label: number }[];
  };
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const asOf = snapshot.as_of;
  const all = snapshot.protocols;
  const watch = new Set(snapshot.watchlist);
  const peers = all.filter((p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0);
  const universe = all.filter((p) => !screenOut(p));
  const candidates = all.filter((p) => tokenLabel(p) === 0 && !screenOut(p));
  const setAside = all.filter((p) => tokenLabel(p) === 0 && screenOut(p)).sort((a, b) => b.tvl_usd - a.tvl_usd);

  const vfit = fitValue(peers, 'winner', asOf);
  const benchFit = fitValue(peers, 'bench', asOf);
  const ofit = fitOdds(universe, asOf);

  // Validation, recomputed from the snapshot.
  const value: Record<string, ValueScores> = {
    winner: valueScores(peers, 'winner', asOf),
    bench: valueScores(peers, 'bench', asOf),
    flat: valueScores(peers, 'flat', asOf),
    v1: valueScores(peers, 'v1', asOf),
  };
  const ladder: Record<string, ValueScores> = {
    flat: value.flat!,
    sizeLine: valueScores(peers, 'line', asOf),
    sizeLineWols: valueScores(peers, 'lineWols', asOf),
    meanOffset: value.bench!,
    winner: value.winner!,
    plusGrowth: valueScores(peers, 'plusGrowth', asOf),
    plusAge: valueScores(peers, 'plusAge', asOf),
    plusChains: valueScores(peers, 'plusChains', asOf),
  };
  const odds: Record<string, OddsScores> = {
    logit: oddsScores(universe, asOf, (tr) => fitOdds(tr, asOf).predict),
    catPrior: oddsScores(universe, asOf, (tr) => fitCatPrior(tr)),
  };
  const oddsLadder: Record<string, OddsScores> = {
    baseRate: oddsScores(universe, asOf, (tr) => fitOdds(tr, asOf, []).predict),
    plusAge: oddsScores(universe, asOf, (tr) => fitOdds(tr, asOf, ['age']).predict),
    plusSize: oddsScores(universe, asOf, (tr) => fitOdds(tr, asOf, ['age', 'size']).predict),
    plusCategory: oddsScores(universe, asOf, (tr) => fitOdds(tr, asOf, ['age', 'size', 'cat']).predict),
    plusChain: odds.logit!,
  };
  const baseRate = universe.reduce((s, p) => s + tokenLabel(p), 0) / universe.length;

  // Placebos.
  const shuffledCats = new PythonRandom(99).shuffle(peers.map((p) => p.category));
  const shuffledPeers = peers.map((p, i) => ({ ...p, category: shuffledCats[i]! }));
  const placeboMed = (splits: Split[]): number => {
    const errs: number[] = [];
    for (const s of splits) {
      const fit = fitValue(s.train.map((i) => shuffledPeers[i]!), 'winner', asOf);
      for (const i of s.test) errs.push(Math.abs(fit.predictLog(shuffledPeers[i]!) - ly(shuffledPeers[i]!)));
    }
    return medianOf(errs);
  };
  const placeboCat = { time: placeboMed(timeSplit(peers)), cv11: placeboMed(cvSplits(peers.length, 11)) };
  const shuffledLabels = new PythonRandom(7).shuffle(universe.map(tokenLabel));
  const labelShuffledRows = universe.map((p, i) => ({ ...p, gecko_id: shuffledLabels[i] ? 'shuffled' : null, symbol: null }));
  const placeboLabel = oddsEval(labelShuffledRows, cvSplits(labelShuffledRows.length, 11), (tr) => fitOdds(tr, asOf).predict);

  // Calibration: OOF CV11 residual quantiles, coverage on the time-split.
  const oof = new Map<number, number>();
  for (const s of cvSplits(peers.length, 11)) {
    const fit = fitValue(s.train.map((i) => peers[i]!), 'winner', asOf);
    for (const i of s.test) oof.set(i, fit.predictLog(peers[i]!));
  }
  const residuals = [...oof.keys()].sort((a, b) => a - b).map((i) => ly(peers[i]!) - oof.get(i)!).sort((a, b) => a - b);
  const quant = (q: number): number => residuals[Math.min(residuals.length - 1, Math.floor(q * residuals.length))]!;
  const tsHeld = new Map<number, number>();
  for (const s of timeSplit(peers)) {
    const fit = fitValue(s.train.map((i) => peers[i]!), 'winner', asOf);
    for (const i of s.test) tsHeld.set(i, fit.predictLog(peers[i]!));
  }
  const coverage = (lo: number, hi: number): number => {
    let inside = 0;
    for (const [i, pred] of tsHeld) {
      const r = ly(peers[i]!) - pred;
      if (r >= lo && r <= hi) inside++;
    }
    return inside / tsHeld.size;
  };
  const absErrs = [...oof.keys()].map((i) => Math.abs(oof.get(i)! - ly(peers[i]!))).sort((a, b) => a - b);
  const calibration = {
    p25p75: { lo: quant(0.25), hi: quant(0.75), coverage: coverage(quant(0.25), quant(0.75)) },
    p10p90: { lo: quant(0.1), hi: quant(0.9), coverage: coverage(quant(0.1), quant(0.9)) },
    q80Factor: Math.exp(absErrs[Math.min(absErrs.length - 1, Math.floor(0.8 * absErrs.length))]!),
  };

  const cohorts: RadarData['validation']['cohorts'] = [];
  for (const [band, lo, hi] of [['under 1y', 0, 365], ['1-2y', 365, 730], ['2-5y', 730, 1825], ['5y+', 1825, Number.MAX_SAFE_INTEGER]] as const) {
    const rows = universe.filter((p) => {
      const a = ageDays(asOf, p.listed_at);
      return a !== null && a >= lo && a < hi;
    });
    const tokens = rows.reduce((s, p) => s + tokenLabel(p), 0);
    cohorts.push({ band, n: rows.length, tokens, rate: rows.length ? tokens / rows.length : 0 });
  }
  const undated = universe.filter((p) => ageDays(asOf, p.listed_at) === null);
  const undatedTokens = undated.reduce((s, p) => s + tokenLabel(p), 0);
  cohorts.push({ band: 'no listed date', n: undated.length, tokens: undatedTokens, rate: undated.length ? undatedTokens / undated.length : 0 });

  // Board rows before bootstrap rank ranges.
  interface Scored {
    p: SnapshotProtocol;
    implied: number;
    odds: number;
    ev: number;
  }
  const scored: Scored[] = candidates.map((p) => {
    const implied = Math.exp(vfit.predictLog(p));
    const o = ofit.predict(p);
    return { p, implied, odds: o, ev: implied * o };
  });
  scored.sort((a, b) => b.ev - a.ev || (a.p.slug < b.p.slug ? -1 : 1));

  // Bootstrap: 200 refits on resampled peers and universe, fixed seed.
  const REFITS = 200;
  const rng = mulberry32(20261209);
  const rankSamples = new Map<string, number[]>(scored.map((s) => [s.p.slug, []]));
  for (let r = 0; r < REFITS; r++) {
    const peerSample = Array.from({ length: peers.length }, () => peers[Math.floor(rng() * peers.length)]!);
    const univSample = Array.from({ length: universe.length }, () => universe[Math.floor(rng() * universe.length)]!);
    const bv = fitValue(peerSample, 'winner', asOf);
    const bo = fitOdds(univSample, asOf, FULL_GROUPS, { cats: ofit.cats, beta0: ofit.beta });
    const evs = scored.map((s) => ({ slug: s.p.slug, ev: Math.exp(bv.predictLog(s.p)) * bo.predict(s.p) }));
    evs.sort((a, b) => b.ev - a.ev || (a.slug < b.slug ? -1 : 1));
    evs.forEach((e, i) => rankSamples.get(e.slug)!.push(i + 1));
  }
  const rankRange = (slug: string): [number, number] => {
    const s = [...rankSamples.get(slug)!].sort((a, b) => a - b);
    const lo = s[Math.floor(0.1 * (s.length - 1))]!;
    const hi = s[Math.ceil(0.9 * (s.length - 1))]!;
    return [lo, hi];
  };
  const widths = scored.map((s) => {
    const [lo, hi] = rankRange(s.p.slug);
    return hi - lo;
  });
  const topStable = scored.slice(0, 10).filter((s) => rankRange(s.p.slug)[1] <= 15).length;

  const board: BoardRow[] = scored.map((s, i) => {
    const plan = farmPlan(s.p, asOf);
    const evRounded = Math.round(s.ev);
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: s.p.mcap_usd,
      listed_at: s.p.listed_at,
      gecko_id: s.p.gecko_id,
      symbol: s.p.symbol,
      token_status: 'pre-token' as const,
      age_days: ageDays(asOf, s.p.listed_at),
      implied_value_usd: evRounded,
      model_implied_usd: Math.round(s.implied),
      odds: Math.round(s.odds * 10000) / 10000,
      expected_value_usd: evRounded,
      rank_range: rankRange(s.p.slug),
      implied_p25_usd: Math.round(s.implied * Math.exp(calibration.p25p75.lo)),
      implied_p75_usd: Math.round(s.implied * Math.exp(calibration.p25p75.hi)),
      implied_p10_usd: Math.round(s.implied * Math.exp(calibration.p10p90.lo)),
      implied_p90_usd: Math.round(s.implied * Math.exp(calibration.p10p90.hi)),
      watchlist: watch.has(s.p.slug),
      farm_steps: plan.steps,
      plan: {
        hours: plan.hours,
        horizon_days: plan.horizon_days,
        gas_usd: plan.gas_usd,
        tx_count: plan.tx_count,
        chain: plan.chain,
        step_hours: plan.step_hours,
      },
    };
  });

  const offsets: Record<string, number> = {};
  for (const [c, v] of [...vfit.offsets.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) offsets[c] = Math.round(v * 10000) / 10000;

  const radar: RadarData = {
    as_of: asOf,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: 'radar-4',
    rows: board,
    validation: {
      value,
      ladder,
      odds,
      oddsLadder,
      oddsBaseRate: { rate: baseRate, brier: baseRate * (1 - baseRate) },
      catPriorCv: odds.catPrior!.cv11,
      placeboCat,
      placeboLabel,
      calibration,
      cohorts,
      fit: { a: vfit.a, b: vfit.b, benchA: benchFit.a, benchB: benchFit.b, offsets },
      bootstrap: { refits: REFITS, medianRangeWidth: medianOf(widths), topStable },
    },
    ledger: {
      total: all.length,
      ranked: board.length,
      watchlist: board.filter((r) => r.watchlist).length,
      offlistAboveFloor: board.filter((r) => !r.watchlist && r.tvl_usd >= snapshot.floor_usd).length,
      early: board.filter((r) => r.tvl_usd < snapshot.floor_usd).length,
      liveToken: all.filter((p) => tokenLabel(p) === 1).length,
      setAside: setAside.length,
      setAsideExamples: setAside.slice(0, 8).map((p) => ({ name: p.name, tvl_usd: p.tvl_usd })),
      oddsUniverse: universe.length,
      oddsUniverseTokens: universe.reduce((s, p) => s + tokenLabel(p), 0),
      peers: peers.length,
    },
    totals: {
      ev: Math.round(board.reduce((s, r) => s + r.expected_value_usd, 0)),
      implied: Math.round(board.reduce((s, r) => s + r.model_implied_usd, 0)),
      checksum: boardChecksum(scored.map((s) => ({ slug: s.p.slug, ev: s.ev }))),
    },
    gas: GAS_USD,
    gasDefault: GAS_DEFAULT,
    carryRate: CARRY_RATE,
    farmCapitalShare: FARM_CAPITAL_SHARE,
    defaultEcon: DEFAULT_ECON,
    refit: {
      peers: peers.map((p) => ({ tvl: p.tvl_usd, mcap: p.mcap_usd as number, cat: catOf(p) })),
      universe: universe.map((p) => ({
        tvl: p.tvl_usd,
        chg: p.change_7d,
        age: ageDays(asOf, p.listed_at),
        chains: p.chains,
        cat: catOf(p),
        label: tokenLabel(p),
      })),
    },
  };
  return { board, radar };
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
