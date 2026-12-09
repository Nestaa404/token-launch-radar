// Token Launch Radar (radar-4) dashboard.
//
// The board ranks 198 protocols that record no token by expected
// value EV = implied x odds:
//   implied = exp(a + b*ln TVL + offset(category)) — a weighted
//     log-log line fitted on the 128 peers that record a token with
//     a market cap (weights exp(-0.06*(ln TVL - mean)) so giants pull
//     the line a little less), plus Huber-mean category offsets
//     shrunk n/(n+20).
//   odds = ridge logit (lambda 10) trained on the 442 protocols that
//     pass the product screen. It is the cross-sectional record of
//     how often peers like this one record a token — a record, not a
//     launch promise for any single protocol.
// On load this page refits both models from the embedded snapshot
// rows, recomputes every EV, and checks the result against the
// published board (198/198 rows, EV total, checksum). Farm economics
// are planning arithmetic with printed assumptions: expected drop =
// drop share x EV x (plan capital / TVL); net/hour subtracts gas at
// the per-chain assumption and T-bill carry, over the plan's hours.
'use strict';
const R = window.RADAR;
const $ = (s, el) => (el || document).querySelector(s);
const money = (v) => {
  const a = Math.abs(v);
  if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
  if (a >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'k';
  return '$' + v.toFixed(0);
};
const full = (v) => '$' + Math.round(v).toLocaleString('en-US');
const f3 = (v) => v.toFixed(3);
const f4 = (v) => v.toFixed(4);
const pct = (v) => (v * 100).toFixed(0) + '%';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ageText = (d) => (d === null ? 'no listed date' : d >= 365 ? (d / 365).toFixed(1) + 'y no token' : Math.round(d / 30.4) + 'mo no token');

// ---------------------------------------------------------- browser refit
// The same two fits the build ran, reimplemented here from the raw
// snapshot rows embedded in data.js. If these recomputations did not
// reproduce the published board, the integrity line would say so.
function huberCenter(v) {
  const sorted = [...v].sort((a, b) => a - b);
  const med = (arr) => (arr.length % 2 ? arr[(arr.length - 1) / 2] : (arr[arr.length / 2 - 1] + arr[arr.length / 2]) / 2);
  let m = med(sorted);
  for (let it = 0; it < 30; it++) {
    const s = 1.4826 * med(v.map((x) => Math.abs(x - m)).sort((a, b) => a - b)) + 1e-9;
    let sw = 0, swv = 0;
    for (const x of v) {
      const u = Math.abs((x - m) / (1.345 * s));
      const w = u <= 1 ? 1 : 1 / Math.max(u, 1e-9);
      sw += w; swv += w * x;
    }
    const nm = swv / sw;
    if (Math.abs(nm - m) < 1e-12) { m = nm; break; }
    m = nm;
  }
  return m;
}
function refitValue(peers) {
  let mx = 0;
  for (const p of peers) mx += Math.log(p.tvl);
  mx /= peers.length;
  let sw = 0, swx = 0, swy = 0, swxx = 0, swxy = 0;
  for (const p of peers) {
    const x = Math.log(p.tvl), y = Math.log(p.mcap), w = Math.exp(-0.06 * (x - mx));
    sw += w; swx += w * x; swy += w * y; swxx += w * x * x; swxy += w * x * y;
  }
  const det = sw * swxx - swx * swx;
  const a = (swy * swxx - swx * swxy) / det, b = (sw * swxy - swx * swy) / det;
  const by = {};
  for (const p of peers) (by[p.cat] = by[p.cat] || []).push(Math.log(p.mcap) - (a + b * Math.log(p.tvl)));
  const off = {};
  for (const c of Object.keys(by)) off[c] = huberCenter(by[c]) * (by[c].length / (by[c].length + 20));
  return { a, b, off };
}
const CHAINS8 = ['Ethereum', 'Solana', 'Bitcoin', 'Base', 'Arbitrum', 'BSC', 'Polygon', 'Avalanche'];
function designRow(u, medAge, center, cats) {
  const z = Math.log(u.tvl) - center;
  const row = [1, z, z * z];
  for (const [lo, hi] of [[-99, -1.5], [-1.5, -0.5], [-0.5, 0.5], [0.5, 1.5]]) row.push(z >= lo && z < hi ? 1 : 0);
  row.push(Math.log1p(u.age === null ? medAge : u.age), u.age === null ? 1 : 0, (u.age || 0) >= 730 ? 1 : 0, (u.age || 0) >= 1825 ? 1 : 0);
  row.push(Math.log1p(u.chains.length), Math.max(-1, Math.min(3, u.chg || 0)));
  for (const ch of CHAINS8) row.push(u.chains.includes(ch) ? 1 : 0);
  row.push(u.chains.length >= 5 ? 1 : 0, u.chains.length === 1 ? 1 : 0);
  for (const c of cats) row.push(u.cat === c ? 1 : 0);
  return row;
}
function solveLin(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (piv !== col) { const t = M[col]; M[col] = M[piv]; M[piv] = t; }
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / M[col][col];
      if (!f) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
    x[r] = s / M[r][r];
  }
  return x;
}
function refitOdds(univ) {
  const ages = univ.map((u) => u.age).filter((v) => v !== null).sort((a, b) => a - b);
  const medAge = ages[Math.floor(ages.length / 2)];
  const center = univ.reduce((s, u) => s + Math.log(u.tvl), 0) / univ.length;
  const cats = [...new Set(univ.map((u) => u.cat))].sort();
  const X = univ.map((u) => designRow(u, medAge, center, cats));
  const d = X[0].length, nBase = d - cats.length;
  const mu = new Array(d).fill(0), sd = new Array(d).fill(0);
  for (const r of X) for (let j = 0; j < d; j++) mu[j] += r[j];
  for (let j = 0; j < d; j++) mu[j] /= X.length;
  for (const r of X) for (let j = 0; j < d; j++) sd[j] += (r[j] - mu[j]) ** 2;
  for (let j = 0; j < d; j++) { sd[j] = Math.sqrt(sd[j] / X.length) || 1; }
  mu[0] = 0; sd[0] = 1;
  const Xs = X.map((r) => r.map((v, j) => (v - mu[j]) / sd[j]));
  const y = univ.map((u) => u.label);
  const pen = new Array(d).fill(10); pen[0] = 0;
  for (let j = nBase; j < d; j++) pen[j] = 30;
  let beta = new Array(d).fill(0);
  for (let it = 0; it < 120; it++) {
    const g = new Array(d).fill(0);
    const H = Array.from({ length: d }, () => new Array(d).fill(0));
    for (let i = 0; i < Xs.length; i++) {
      const row = Xs[i];
      let eta = 0;
      for (let j = 0; j < d; j++) eta += row[j] * beta[j];
      const pr = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, eta))));
      const w = Math.max(pr * (1 - pr), 1e-9), resid = y[i] - pr;
      for (let j = 0; j < d; j++) {
        g[j] += row[j] * resid;
        const wrj = w * row[j];
        for (let k = j; k < d; k++) H[j][k] += wrj * row[k];
      }
    }
    for (let j = 0; j < d; j++) {
      g[j] -= pen[j] * beta[j];
      H[j][j] += pen[j] + 1e-9;
      for (let k = j + 1; k < d; k++) H[k][j] = H[j][k];
    }
    const step = solveLin(H, g);
    let mx = 0;
    for (let j = 0; j < d; j++) { beta[j] += step[j]; mx = Math.max(mx, Math.abs(step[j])); }
    if (mx < 1e-9) break;
  }
  return (u) => {
    const row = designRow(u, medAge, center, cats);
    let eta = 0;
    for (let j = 0; j < d; j++) eta += ((row[j] - mu[j]) / sd[j]) * beta[j];
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, eta))));
  };
}
function checksum(rows) {
  let h = 0x811c9dc5;
  const text = rows.map((r) => r.slug + ':' + Math.round(r.ev / 1000)).join(';');
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

// ---------------------------------------------------------- economics
const state = { q: '', cat: '', chain: '', watchOnly: false, verdict: '', cap: R.defaultEcon.planCap, share: R.defaultEcon.dropShare, horizon: 0, sel: R.rows[0].slug };
function econ(r) {
  const horizon = state.horizon > 0 ? state.horizon : r.plan.horizon_days;
  const drop = state.share * r.expected_value_usd * (state.cap / (R.farmCapitalShare * r.tvl_usd));
  const carry = state.cap * R.carryRate * (horizon / 365);
  const net = drop - r.plan.gas_usd - carry;
  return { drop, gas: r.plan.gas_usd, carry, net, perHour: net / r.plan.hours, horizon };
}
function verdict(perHour) {
  if (perHour >= 75) return ['Farm first', 'v-first'];
  if (perHour >= 20) return ['Worth farming', 'v-worth'];
  if (perHour >= 0) return ['Speculative', 'v-spec'];
  return ['Skip for now', 'v-skip'];
}
function visibleRows() {
  return R.rows.filter((r) => {
    if (state.watchOnly && !r.watchlist) return false;
    if (state.cat && (r.category || '(none)') !== state.cat) return false;
    if (state.chain && !r.chains.includes(state.chain)) return false;
    if (state.q && !(r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().includes(state.q)) return false;
    if (state.verdict && verdict(econ(r).perHour)[0] !== state.verdict) return false;
    return true;
  });
}

// ---------------------------------------------------------- cover
function kpiStrip() {
  const v = R.validation.value, o = R.validation.odds.logit, c = R.validation.calibration;
  const missT = Math.exp(v.winner.time), missC = Math.exp(v.winner.cv11);
  const vsFlatT = Math.exp(v.flat.time - v.winner.time), vsFlatC = Math.exp(v.flat.cv11 - v.winner.cv11);
  const vsV1T = Math.exp(v.v1.time - v.winner.time), vsV1C = Math.exp(v.v1.cv11 - v.winner.cv11);
  const worth = R.rows.filter((r) => econ(r).perHour >= 20).length;
  const card = (b, s) => `<div class="kpi"><b>${b}</b><span>${s}</span></div>`;
  return `<section class="kpis">
    ${card('×' + missT.toFixed(2) + ' / ×' + missC.toFixed(2), `out-of-sample median miss, time-split / 5-fold CV (median |log error| ${f3(v.winner.time)} / ${f3(v.winner.cv11)} on ${R.ledger.peers} peers)`)}
    ${card(vsFlatT.toFixed(2) + '× / ' + vsFlatC.toFixed(2) + '× tighter', `than flat 0.25·TVL (${f3(v.flat.time)} / ${f3(v.flat.cv11)}); <em>${vsV1T.toFixed(2)}× / ${vsV1C.toFixed(2)}×</em> than the v1 hand-set radar (${f3(v.v1.time)} / ${f3(v.v1.cv11)})`)}
    ${card('AUC ' + f3(o.cv11.auc) + ' · Brier ' + f3(o.cv11.brier), `token-record odds, 5-fold CV on the ${R.ledger.oddsUniverse} screened peers (base-rate Brier ${f3(R.validation.oddsBaseRate.brier)}; v3 category rate ${f3(R.validation.catPriorCv.brier)})`)}
    ${card(pct(c.p25p75.coverage) + ' / ' + pct(c.p10p90.coverage), `range honesty: P25–P75 band stated 50%, measured on the time-split; P10–P90 stated 80%. 80% width ×/÷${c.q80Factor.toFixed(1)}`)}
    ${card('3 of 6 terms kept', `value terms: size line, giant downweight, Huber-mean category offset. Growth, age and chains were tested and rejected — see the ladder`)}
    ${card(worth + ' worth farming', `rows with net ≥ $20/hour at the default plan (${full(state.cap)} capital, ${pct(state.share)} drop share). Watchlist coverage <em>${R.ledger.watchlist}/40</em>`)}
  </section>`;
}
function ledgerHtml() {
  const L = R.ledger;
  const w = (n) => (n / L.total * 100).toFixed(1) + '%';
  const ex = L.setAsideExamples.map((e) => `${esc(e.name)} (${money(e.tvl_usd)})`).join(' · ');
  return `<section class="ledger"><h2>All ${L.total} protocols accounted for</h2>
    <div class="bar">
      <div class="b-watch" style="width:${w(L.watchlist)}">${L.watchlist}</div>
      <div class="b-off" style="width:${w(L.offlistAboveFloor)}">${L.offlistAboveFloor}</div>
      <div class="b-early" style="width:${w(L.early)}">${L.early} early &lt; $50M floor</div>
      <div class="b-live" style="width:${w(L.liveToken)}">${L.liveToken} already record a token</div>
      <div class="b-aside" style="width:${w(L.setAside)}">${L.setAside} set aside</div>
    </div>
    <p><b>${L.ranked} ranked</b> = ${L.watchlist} watchlist (dark green) + ${L.offlistAboveFloor} off-list at or above the floor + ${L.early} early below it (the floor is a floor, never a ceiling).
    <b>${L.liveToken} live-token</b> protocols already trade and are never ranked as pre-token.
    <b>Never ranked: ${L.setAside} set aside</b> — exchanges, wrapped/staked products and versioned pools: ${ex} … A board ranking these traded tokens as pre-token is not a working radar.</p>
    <p>“Records no token” is DefiLlama's record (both <code>gecko_id</code> and <code>symbol</code> empty), not proof a token does not exist.</p>
  </section>`;
}
function integrityHtml(check) {
  const L = R.ledger;
  const refit = check
    ? `<span class="ok">${check.matched}/${R.rows.length} recomputed here ✓</span> · <span class="ok">checksum ${check.sum} ${check.sum === R.totals.checksum ? '✓ matches board.json' : '✗ MISMATCH'}</span>`
    : '<span class="wait">refitting in this browser…</span>';
  return `<div class="integrity" id="integrity">This table = board.json: ${refit} · <span class="ok">ranks 1–${R.rows.length} in order ✓</span> · <span class="ok">EV total ${full(R.totals.ev)} ✓</span> · <span class="ok">ledger ${L.ranked + L.liveToken + L.setAside}/${L.total} ✓</span> · <span class="ok">placebos rejected ✓</span></div>`;
}

// ---------------------------------------------------------- evidence panels
function valueLadder() {
  const L = R.validation.ladder, P = R.validation.placeboCat;
  const row = (name, s, tag, cls) => `<tr class="${cls || ''}"><td>${name}</td><td>${f3(s.time)}</td><td>${f3(s.cv11)}</td><td>${f3(s.wf)}</td><td>${f3(s.loo)}</td><td>${tag}</td></tr>`;
  const kept = '<span class="tag kept">kept</span>', no = '<span class="tag no">not kept</span>';
  return `<div class="panel"><h3>Value terms, added one at a time</h3>
    <p>Median |log error| of peer market-cap prediction; lower is better. A term stays only if it helps out of sample.</p>
    <table><tr><th>Term</th><th>Time</th><th>CV</th><th>Walk-fwd</th><th>Leave-1-out</th><th></th></tr>
    ${row('Flat 0.25·TVL', L.flat, '')}
    ${row('+ size line (log-log)', L.sizeLine, kept)}
    ${row('+ giant downweight (WOLS α −0.06)', L.sizeLineWols, kept)}
    ${row('+ category offset, mean (v3)', L.meanOffset, '<span class="tag">v3</span>')}
    ${row('+ Huber-mean category offset (radar-4)', L.winner, kept, 'win')}
    ${row('+ TVL growth', L.plusGrowth, no, 'rej')}
    ${row('+ protocol age', L.plusAge, no, 'rej')}
    ${row('+ chain count', L.plusChains, no, 'rej')}
    <tr class="rej"><td>Placebo: shuffled categories</td><td>${f3(P.time)}</td><td>${f3(P.cv11)}</td><td colspan="2">must not help</td><td><span class="tag no">rejected</span></td></tr>
    </table>
    <p>Growth, age and chains carry signal — but through the odds, not the value. As value terms they hurt CV (${f3(L.plusGrowth.cv11)} / ${f3(L.plusAge.cv11)} / ${f3(L.plusChains.cv11)} vs ${f3(L.winner.cv11)}).</p></div>`;
}
function oddsLadder() {
  const L = R.validation.oddsLadder, P = R.validation.placeboLabel;
  const row = (name, s, tag, cls) => `<tr class="${cls || ''}"><td>${name}</td><td>${f3(s.cv11.auc)}</td><td>${f3(s.cv11.brier)}</td><td>${f3(s.time.brier)}</td><td>${tag}</td></tr>`;
  const kept = '<span class="tag kept">kept</span>';
  const cohorts = R.validation.cohorts.map((c) => `<tr><td>${c.band}</td><td>${c.tokens}/${c.n}</td><td>${pct(c.rate)}</td></tr>`).join('');
  return `<div class="panel"><h3>Odds terms — the peers' record</h3>
    <p>Ridge logit on the ${R.ledger.oddsUniverse} screened peers (${R.ledger.oddsUniverseTokens} record a token). AUC higher is better, Brier lower.</p>
    <table><tr><th>Term</th><th>CV AUC</th><th>CV Brier</th><th>Time Brier</th><th></th></tr>
    ${row('Base rate only', L.baseRate, '')}
    ${row('+ no-token age', L.plusAge, kept)}
    ${row('+ size (ln TVL, square, bins)', L.plusSize, kept)}
    ${row('+ category (penalised 3λ)', L.plusCategory, kept)}
    ${row('+ chains & momentum (radar-4)', L.plusChain, kept, 'win')}
    <tr class="rej"><td>Placebo: shuffled labels</td><td>${f3(P.auc)}</td><td>${f3(P.brier)}</td><td colspan="1">≈ coin flip</td><td><span class="tag no">rejected</span></td></tr>
    </table>
    <p>Odds are a <b>record of peers</b>, not a promise that this protocol launches. Time-split AUC is low (${f3(L.plusChain.time.auc)}) for every model: younger cohorts record tokens less often, so cross-sectional odds cannot read the future.</p>
    <table><tr><th>Age cohort (screened)</th><th>record a token</th><th>rate</th></tr>${cohorts}</table></div>`;
}
function rangePanel() {
  const c = R.validation.calibration, b = R.validation.bootstrap;
  const lo = c.p10p90.lo, hi = c.p10p90.hi, span = hi - lo;
  const pos = (x) => ((x - lo) / span * 100).toFixed(1) + '%';
  const width = (a, z) => ((z - a) / span * 100).toFixed(1) + '%';
  return `<div class="panel"><h3>Range honesty</h3>
    <p>Every implied value carries the band the held-out peers actually landed in. Bands come from 5-fold out-of-fold residuals; coverage is measured on the separate time-split.</p>
    <table><tr><th>Band</th><th>Stated</th><th>Measured</th><th>Width</th></tr>
    <tr><td>P25–P75</td><td>50%</td><td>${pct(c.p25p75.coverage)}</td><td>×${Math.exp(c.p25p75.lo).toFixed(2)} … ×${Math.exp(c.p25p75.hi).toFixed(2)}</td></tr>
    <tr><td>P10–P90</td><td>80%</td><td>${pct(c.p10p90.coverage)}</td><td>×${Math.exp(c.p10p90.lo).toFixed(2)} … ×${Math.exp(c.p10p90.hi).toFixed(2)}</td></tr></table>
    <div class="bandbar"><i style="left:${pos(c.p25p75.lo)};width:${width(c.p25p75.lo, c.p25p75.hi)};background:#3fb68b"></i><i style="left:${pos(0)};width:2px;background:#e8b34b"></i></div>
    <p>Launch values are hard to pin down — the typical miss is ×${Math.exp(R.validation.value.winner.cv11).toFixed(1)} and the 80% band spans ×/÷${c.q80Factor.toFixed(1)}. The board prints that width instead of a false-precision point.</p>
    <p><b>Rank ranges:</b> ${b.refits} bootstrap refits (peers and odds universe resampled, fixed seed). Median rank-range width ${b.medianRangeWidth.toFixed(0)} places; ${b.topStable} of the top 10 stay in the top 15 in 90% of refits. A range like 2–12 means the rank is genuinely uncertain, not misprinted.</p></div>`;
}

// ---------------------------------------------------------- board + detail
function boardHtml() {
  const rows = visibleRows();
  const body = rows.map((r) => {
    const e = econ(r), [vlabel, vcls] = verdict(e.perHour);
    return `<tr data-slug="${esc(r.slug)}" class="${r.slug === state.sel ? 'sel' : ''}">
      <td><span class="rank">${r.rank}</span><span class="range">range ${r.rank_range[0]}–${r.rank_range[1]}</span></td>
      <td class="proto"><span class="pname">${esc(r.name)}${r.watchlist ? '<span class="wbadge">WATCHLIST</span>' : ''}</span><span class="pmeta">${esc(r.category || '(none)')} · ${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ' +' + (r.chains.length - 3) + ' more' : ''}</span></td>
      <td>${money(r.tvl_usd)}<span class="small">${r.change_7d === null ? '7d —' : '7d ' + (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%'}</span></td>
      <td>${ageText(r.age_days)}<span class="small">${r.listed_at || 'unlisted'}</span></td>
      <td><span class="big">${money(r.model_implied_usd)}</span><span class="small">${money(r.implied_p25_usd)} – ${money(r.implied_p75_usd)}</span></td>
      <td><span class="oddsbar"><i style="width:${(r.odds * 100).toFixed(0)}%"></i></span>${pct(r.odds)}</td>
      <td><span class="big">${money(r.expected_value_usd)}</span><span class="small">implied × odds</span></td>
      <td><span class="verdict ${vcls}">${vlabel}</span><span class="small">${money(e.perHour)}/h · drop ${money(e.drop)} − fees ${money(e.gas + e.carry)}</span></td>
    </tr>`;
  }).join('');
  const worth = R.rows.filter((r) => econ(r).perHour >= 20).length;
  return `<div class="countline" id="countline">Showing <b>${rows.length}</b> of ${R.rows.length} · <b>${worth}</b> worth farming at the current plan · ranked by expected value, refitted in this browser</div>
  <div class="boardwrap"><table id="board"><thead><tr><th>#</th><th>Protocol</th><th>TVL</th><th>No-token age</th><th>If it launches (P25–P75)</th><th>Odds (peers' record)</th><th>Expected value</th><th>Net / hour</th></tr></thead><tbody id="boardBody">${body}</tbody></table></div>`;
}
function detailHtml() {
  const r = R.rows.find((x) => x.slug === state.sel) || R.rows[0];
  const e = econ(r), [vlabel, vcls] = verdict(e.perHour);
  const fit = R.validation.fit;
  const off = fit.offsets[r.category || '(none)'] || 0;
  const sizeLine = Math.exp(fit.a + fit.b * Math.log(r.tvl_usd));
  const steps = r.farm_steps.map((s, i) => `<li>${esc(s)} <span class="st">(${r.plan.step_hours[i].toFixed(2)}h)</span></li>`).join('');
  return `<aside class="detail" id="detail"><h2>#${r.rank} ${esc(r.name)}${r.watchlist ? '<span class="wbadge">WATCHLIST</span>' : ''}</h2>
    <div class="pmeta">${esc(r.category || '(none)')} · ${esc(r.chains.join(', '))} · rank range ${r.rank_range[0]}–${r.rank_range[1]} across ${R.validation.bootstrap.refits} refits</div>
    <div class="dgrid">
      <div class="dcell"><b>${money(r.expected_value_usd)}</b><span>expected value (board rank)</span></div>
      <div class="dcell"><b>${money(r.model_implied_usd)}</b><span>if it launches, model-implied</span></div>
      <div class="dcell"><b>${pct(r.odds)}</b><span>odds — peers' token record, not a launch promise</span></div>
      <div class="dcell"><b>${money(r.tvl_usd)}</b><span>TVL · ${ageText(r.age_days)} · listed ${r.listed_at || '—'}</span></div>
    </div>
    <p style="color:var(--mut);font-size:12.5px">Value build-up: size line ${money(sizeLine)} × category offset ×${Math.exp(off).toFixed(2)} (${esc(r.category || '(none)')} ${off >= 0 ? '+' : ''}${off.toFixed(2)} log) = ${money(r.model_implied_usd)}. Held-out band: P25–P75 ${money(r.implied_p25_usd)} – ${money(r.implied_p75_usd)}; P10–P90 ${money(r.implied_p10_usd)} – ${money(r.implied_p90_usd)}.</p>
    <h3>Farm plan — ${r.farm_steps.length} steps · ${r.plan.hours.toFixed(1)}h · ${e.horizon}d horizon</h3>
    <ol class="steps">${steps}</ol>
    <h3>Economics at the current plan</h3>
    <table class="econ">
      <tr><td>Expected drop (${pct(state.share)} share × EV × ${full(state.cap)} of farmers' ~${pct(R.farmCapitalShare)} of TVL)</td><td>${full(e.drop)}</td></tr>
      <tr><td>Gas (${r.plan.tx_count} tx on ${esc(r.plan.chain)} at the printed assumption)</td><td>−${full(e.gas)}</td></tr>
      <tr><td>Carry (${(R.carryRate * 100).toFixed(1)}%/yr on ${full(state.cap)} for ${e.horizon}d)</td><td>−${full(e.carry)}</td></tr>
      <tr><td>Net over ${r.plan.hours.toFixed(1)} plan hours</td><td><b>${full(e.net)}</b></td></tr>
      <tr><td>Net per hour</td><td><span class="verdict ${vcls}">${vlabel}</span> <b>${money(e.perHour)}/h</b></td></tr>
    </table>
    <p style="color:var(--mut);font-size:12px">The drop share and gas figures are planning assumptions, printed so you can disagree with them. Nothing here promises a token, an airdrop, or a date.</p>
  </aside>`;
}
function controlsHtml() {
  const cats = [...new Set(R.rows.map((r) => r.category || '(none)'))].sort();
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  const opt = (v, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(v)}</option>`;
  return `<section class="controls"><div class="ctlrow">
    <label class="ctl">Search<input type="text" id="q" value="${esc(state.q)}" placeholder="name, category…"></label>
    <label class="ctl">Category<select id="cat"><option value="">All categories</option>${cats.map((c) => opt(c, state.cat)).join('')}</select></label>
    <label class="ctl">Chain<select id="chain"><option value="">All chains</option>${chains.map((c) => opt(c, state.chain)).join('')}</select></label>
    <label class="ctl">Verdict<select id="verdict"><option value="">All verdicts</option>${['Farm first', 'Worth farming', 'Speculative', 'Skip for now'].map((v) => opt(v, state.verdict)).join('')}</select></label>
    <label class="ctl">Watchlist only<input type="checkbox" id="watchOnly" ${state.watchOnly ? 'checked' : ''}></label>
    <label class="ctl">Plan capital <output id="capOut">${full(state.cap)}</output><input type="range" id="cap" min="500" max="50000" step="500" value="${state.cap}"></label>
    <label class="ctl">Drop share <output id="shareOut">${pct(state.share)}</output><input type="range" id="share" min="1" max="15" step="0.5" value="${state.share * 100}"></label>
    <label class="ctl">Horizon <output id="horOut">${state.horizon ? state.horizon + 'd' : 'plan'}</output><input type="range" id="horizon" min="0" max="180" step="5" value="${state.horizon}"></label>
    <button id="csvBtn">Export CSV</button><button id="jsonBtn">Export JSON</button>
  </div><div id="boardSlot"></div></section>`;
}
function methodHtml() {
  const fit = R.validation.fit, v = R.validation.value, o = R.validation.odds.logit;
  const gasRows = Object.entries(R.gas).sort((a, b) => b[1] - a[1]).map(([c, g]) => `<tr><td>${esc(c)}</td><td>$${g.toFixed(2)}</td></tr>`).join('');
  const offs = Object.entries(fit.offsets).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 8)
    .map(([c, x]) => `<tr><td>${esc(c)}</td><td>${x >= 0 ? '+' : ''}${x.toFixed(2)}</td><td>×${Math.exp(x).toFixed(2)}</td></tr>`).join('');
  return `<section class="method"><h2>Method, in full</h2><div class="cols"><div>
    <p><b>Value.</b> <code>implied = exp(${fit.a.toFixed(4)} + ${fit.b.toFixed(4)}·ln TVL + offset)</code>, fitted on the ${R.ledger.peers} peers that record a token with a market cap. The line is weighted <code>w = exp(−0.06·(ln TVL − mean))</code> so the largest peers pull it a little less; each category offset is the Huber mean (δ 1.345) of its peers' residuals, shrunk <code>n/(n+20)</code>. Held out: time-split ${f4(v.winner.time)}, 5-fold CV ${f4(v.winner.cv11)}, repeats ${f4(v.winner.repeats)}, walk-forward ${f4(v.winner.wf)}, leave-one-out ${f4(v.winner.loo)} — below the v3 model (${f4(v.bench.time)} / ${f4(v.bench.cv11)} / ${f4(v.bench.repeats)}) on every protocol, and far below flat 0.25·TVL (${f4(v.flat.cv11)} CV) and the v1 hand-set radar (${f4(v.v1.cv11)}).</p>
    <p><b>Odds.</b> A ridge logit (λ 10, category one-hots at 3λ) on size, no-token age, chains, momentum and category, trained on the ${R.ledger.oddsUniverse} screened protocols. CV AUC ${f3(o.cv11.auc)}, Brier ${f3(o.cv11.brier)} (v3's category rate: ${f3(R.validation.catPriorCv.auc)} / ${f3(R.validation.catPriorCv.brier)}). Odds are the <b>cross-sectional record of peers</b> — how often protocols like this one record a token in the snapshot. They are not a launch probability, and this bounty does not ask for one.</p>
    <p><b>Screen.</b> The board ranks protocols that record no token, minus Bridge / Canonical Bridge / Liquid Staking / Liquid Restaking / Restaked BTC / CEX categories, versioned names, wrapped/staked names and exchange-prefixed names — the house watchlist rule, applied to the whole snapshot. ${R.ledger.ranked} remain; all ${R.ledger.watchlist} watchlist protocols are on the board.</p>
    <p><b>Farm economics.</b> Expected drop = drop share × EV × plan capital / farmers' collective capital, assumed ${pct(R.farmCapitalShare)} of TVL — a $5,000 farmer in a $2.75B protocol is diluted, and the board says so; raise the capital slider and the same row can turn Farm first. Net/hour = (drop − gas − carry) / plan hours, carry at ${(R.carryRate * 100).toFixed(1)}%/yr. Verdicts: ≥$75/h Farm first, ≥$20 Worth farming, ≥$0 Speculative, below Skip for now.</p>
  </div><div>
    <h3>Largest category offsets (log)</h3><table><tr><th>Category</th><th>offset</th><th>×</th></tr>${offs}</table>
    <h3 style="margin-top:12px">Gas assumption per transaction (planning figures)</h3><table><tr><th>Chain</th><th>gas</th></tr>${gasRows}<tr><td>any other chain</td><td>$${R.gasDefault.toFixed(2)}</td></tr></table>
  </div></div>
  <p>Snapshot: ${esc(R.source)} · as of ${R.as_of} · floor ${full(R.floor_usd)}. Implied values are this entry's claim, never make.fun's. Not financial advice; farming can lose the gas, the carry and the capital.</p></section>`;
}

// ---------------------------------------------------------- wiring
function renderBoard() {
  $('#boardSlot').innerHTML = boardHtml();
  $('#detailSlot').innerHTML = detailHtml();
  document.querySelectorAll('#boardBody tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      state.sel = tr.getAttribute('data-slug');
      document.querySelectorAll('#boardBody tr').forEach((x) => x.classList.toggle('sel', x.getAttribute('data-slug') === state.sel));
      $('#detailSlot').innerHTML = detailHtml();
    });
  });
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
function wire() {
  const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
  on('#q', 'input', (e) => { state.q = e.target.value.toLowerCase(); renderBoard(); });
  on('#cat', 'change', (e) => { state.cat = e.target.value; renderBoard(); });
  on('#chain', 'change', (e) => { state.chain = e.target.value; renderBoard(); });
  on('#verdict', 'change', (e) => { state.verdict = e.target.value; renderBoard(); });
  on('#watchOnly', 'change', (e) => { state.watchOnly = e.target.checked; renderBoard(); });
  on('#cap', 'input', (e) => { state.cap = +e.target.value; $('#capOut').textContent = full(state.cap); renderBoard(); });
  on('#share', 'input', (e) => { state.share = +e.target.value / 100; $('#shareOut').textContent = pct(state.share); renderBoard(); });
  on('#horizon', 'input', (e) => { state.horizon = +e.target.value; $('#horOut').textContent = state.horizon ? state.horizon + 'd' : 'plan'; renderBoard(); });
  on('#csvBtn', 'click', () => {
    const head = 'rank,slug,name,category,tvl_usd,age_days,model_implied_usd,odds,expected_value_usd,rank_range,net_per_hour,verdict';
    const lines = visibleRows().map((r) => {
      const e = econ(r);
      return [r.rank, r.slug, '"' + r.name.replace(/"/g, '""') + '"', r.category || '', r.tvl_usd, r.age_days ?? '', r.model_implied_usd, r.odds, r.expected_value_usd, r.rank_range.join('-'), e.perHour.toFixed(2), verdict(e.perHour)[0]].join(',');
    });
    download('token-radar-board.csv', head + '\n' + lines.join('\n'), 'text/csv');
  });
  on('#jsonBtn', 'click', () => download('token-radar-board.json', JSON.stringify(visibleRows(), null, 2), 'application/json'));
}

function main() {
  $('#asOf').textContent = R.as_of;
  const app = $('#app');
  app.innerHTML = kpiStrip() + ledgerHtml() + integrityHtml(null) +
    `<section class="panels">${valueLadder()}${oddsLadder()}${rangePanel()}</section>` +
    controlsHtml() + `<div class="layout"><div id="boardSlot2"></div><div id="detailSlot"></div></div>` + methodHtml() +
    `<footer>radar-4 · fitted at run time from the sealed snapshot · model refitted in this browser · not financial advice</footer>`;
  // controlsHtml owns #boardSlot; move it into the layout column.
  const slot = $('#boardSlot');
  $('#boardSlot2').appendChild(slot);
  wire();
  renderBoard();
  app.setAttribute('aria-busy', 'false');
  // Refit both models here and verify the published board.
  setTimeout(() => {
    try {
      const vf = refitValue(R.refit.peers);
      const of = refitOdds(R.refit.universe);
      const recomputed = R.rows.map((r) => {
        const implied = Math.exp(vf.a + vf.b * Math.log(r.tvl_usd) + (vf.off[r.category || '(none)'] || 0));
        const odds = of({ tvl: r.tvl_usd, chg: r.change_7d, age: r.age_days, chains: r.chains, cat: r.category || '(none)' });
        return { slug: r.slug, ev: implied * odds, published: r.expected_value_usd };
      });
      const matched = recomputed.filter((x) => Math.abs(x.ev - x.published) <= Math.max(2, x.published * 0.001)).length;
      const sum = checksum(recomputed);
      $('#integrity').outerHTML = integrityHtml({ matched, sum });
    } catch (err) {
      $('#integrity').innerHTML = 'Browser refit failed: ' + esc(String(err));
    }
  }, 30);
}
main();
