// Launch Radar v2 dashboard.
//
// The value model (lib/model.ts, recomputed from the sealed snapshot on every
// run): log(implied) = a + b*log(TVL) + effect(category), fitted by OLS on
// the 128 launched peers, category effects shrunk by k=6. Held out twice
// against the v1 hand-set constants, median |log error|:
//   time-split (older peers train, younger test): fitted 1.119 vs hand-set 1.661
//   five-fold CV (seed 11, pooled):               fitted 1.253 vs hand-set 1.623
// Each row's range is the 80th percentile of the pooled out-of-fold log
// errors applied both ways. Growth, chain count and age carry no value
// weight: their Spearman signal against log(mcap/TVL) is -0.01, -0.07 and
// +0.01 against log(TVL) at -0.38, so they appear only in verdict risk notes
// and peer-record rates. This file renders window.RADAR (data.js, written by
// main.ts from the same computation the board was ranked with): header and
// integrity strip, validation panels, the filterable board, per-protocol
// detail with model breakdown and costed verdict, and the peer tables.
'use strict';

const D = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function money(v) {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(v >= 1e8 ? 0 : 1)}M`;
  if (v >= 1e3) return `$${Math.round(v / 1e3)}k`;
  return `$${Math.round(v)}`;
}
function moneyFull(v) { return `$${Math.round(v).toLocaleString('en-US')}`; }
function pct(v) {
  if (v === null || v === undefined) return '—';
  const s = `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`;
  return `<span class="${v >= 0 ? 'pos' : 'neg'}">${s}</span>`;
}
function ageText(days) {
  if (days === null || days === undefined) return '—';
  return days >= 730 ? `${(days / 365).toFixed(1)}y` : `${days}d`;
}
function verdictClass(tier) {
  return { 'Farm first': 'v-farm', 'Worth farming': 'v-worth', Speculative: 'v-spec', 'Skip for now': 'v-skip' }[tier] || 'v-spec';
}

// ------------------------------------------------------------ header + strip

function renderHeader() {
  const v = D.validation;
  const f = D.fitted;
  $('lede').innerHTML =
    `Every value term is <b>fitted on the ${f.peer_count} launched peers</b> in the sealed snapshot and ` +
    `<b>held out twice</b> against the old hand-set constants: median log error ` +
    `<b>${v.time_split.fitted.median_abs_log_err.toFixed(2)} vs ${v.time_split.v1.median_abs_log_err.toFixed(2)}</b> on a time-split, ` +
    `<b>${v.cv5.fitted.median_abs_log_err.toFixed(2)} vs ${v.cv5.v1.median_abs_log_err.toFixed(2)}</b> in five-fold cross-validation. ` +
    `Each row carries the range that error earns, a peer-record rate, and a farm verdict priced in gas and capital.`;
  $('formula').innerHTML =
    `log(implied) = ${f.a.toFixed(2)} + ${f.b.toFixed(3)}·log(TVL) + effect(category) ` +
    `<span class="dim">· effect = Σ peer residuals / (peers + ${f.shrinkage_k}) · 80% range ×/÷ ${v.interval_factor.toFixed(1)} · model ${esc(D.model_version)}</span>`;
  const i = D.integrity;
  const chips = [
    ['good', `Snapshot <b>${esc(D.as_of)}</b>`],
    ['', `<b>${i.protocols_total}</b> protocols scanned`],
    ['', `<b>${i.peer_count}</b> launched peers fitted`],
    ['', `<b>${i.board_rows}</b> board rows`],
    ['good', `Watchlist <b>${i.watchlist_covered}/${i.watchlist_size}</b> covered`],
    ['', `<b>${i.below_floor_rows}</b> rows below the $50M floor`],
    ['', `<b>${i.records_token}</b> record a token (peer view, not ranked)`],
    ['', `Excluded: <b>${i.excluded_cex}</b> exchanges · <b>${i.excluded_versioned}</b> versioned pools · <b>${i.excluded_wrapped_name}</b> wrapped/staked names · <b>${i.excluded_product_category}</b> traded-token products`],
    ['warn', `<b>${i.caution_rows}</b> rows flagged: category next to traded-token products`],
  ];
  $('strip').innerHTML = chips.map(([cls, html]) => `<span class="chip ${cls}">${html}</span>`).join('');
  $('source-note').textContent = `Snapshot source: ${D.source}. Watchlist floor ${moneyFull(D.floor_usd)}. The board ranks protocols that record no token; “records no token” is the snapshot’s record, never proof of absence.`;
}

// ------------------------------------------------------------ validation panels

function scoreRow(label, score) {
  const cls = label.includes('(v2)') ? 'win' : 'lose';
  return `<tr><td>${label}</td><td class="${cls}">${score.median_abs_log_err.toFixed(3)}</td><td>${score.spearman.toFixed(2)}</td><td>${score.q80_abs_log_err.toFixed(2)}</td></tr>`;
}

function renderValidation() {
  const v = D.validation;
  const peerMini = D.peers_showcase.slice(0, 6).map((p) =>
    `<tr><td>${esc(p.name)}</td><td>${money(p.mcap_usd)}</td><td>${money(p.predicted_usd)}</td><td>${p.log_error >= 0 ? '+' : '−'}${Math.abs(p.log_error).toFixed(2)}</td></tr>`).join('');
  const signals = v.feature_signals.map((s) =>
    `<tr><td>${esc(s.feature)}</td><td class="${Math.abs(s.spearman) > 0.2 ? 'win' : 'lose'}">${s.spearman >= 0 ? '+' : '−'}${Math.abs(s.spearman).toFixed(2)}</td><td>${s.n}</td></tr>`).join('');
  $('validation').innerHTML = `
  <div class="panel">
    <h2>Held out twice — median |log error|</h2>
    <table class="mini"><tr><th>Time-split · train ${v.time_split.train_n} older peers, test ${v.time_split.test_n} younger (from ${esc(v.time_split.split_at)})</th><th>Median</th><th>Spearman</th><th>80th pct</th></tr>
    ${scoreRow('v1 hand-set constants', v.time_split.v1)}
    ${scoreRow('log-log only', v.time_split.loglog)}
    ${scoreRow('fitted + category (v2)', v.time_split.fitted)}</table>
    <table class="mini"><tr><th>Five-fold CV · seed ${v.cv5.seed}, pooled out-of-fold, slopes ${v.cv5.fold_slopes.map((s) => s.toFixed(2)).join(' / ')}</th><th>Median</th><th>Spearman</th><th>80th pct</th></tr>
    ${scoreRow('v1 hand-set constants', v.cv5.v1)}
    ${scoreRow('log-log only', v.cv5.loglog)}
    ${scoreRow('fitted + category (v2)', v.cv5.fitted)}</table>
    <p>The fitted model beats the hand-set one on peers it never saw, in both protocols. The 80th-percentile error sets every row’s range: <b>×/÷ ${v.interval_factor.toFixed(1)}</b>.</p>
  </div>
  <div class="panel">
    <h2>Why growth, chains and age carry no value weight</h2>
    <table class="mini"><tr><th>Feature vs log(mcap/TVL), 128 peers</th><th>Spearman</th><th>n</th></tr>${signals}</table>
    <p>v1 multiplied by all three. The peers say they are noise next to size, so v2 drops them from value and keeps them where they earn their place: momentum and thin-evidence notes inside each verdict, and the peer-record rates in every detail view.</p>
  </div>
  <div class="panel">
    <h2>Fitted peers: predicted vs realised</h2>
    <table class="mini"><tr><th>Peer (already trades)</th><th>Realised mcap</th><th>Model</th><th>Log err</th></tr>${peerMini}</table>
    <p>Typical peers first, then the largest, then the biggest misses — the full peer and category tables sit below the board. Verdicts score the implied low end, the peer record, qualifying gas and momentum; <b>5+ Farm first · 3–4 Worth farming · 1–2 Speculative · 0− Skip</b>.</p>
  </div>`;
}

// ------------------------------------------------------------ board

const state = { q: '', cat: '', chain: '', verdict: '', watch: false, sort: 'rank', detail: null };
const logMin = Math.log(Math.min(...D.rows.map((r) => r.implied_low_usd)));
const logMax = Math.log(Math.max(...D.rows.map((r) => r.implied_high_usd)));
const logPos = (v) => ((Math.log(v) - logMin) / (logMax - logMin)) * 100;

function visibleRows() {
  const q = state.q.trim().toLowerCase();
  let rows = D.rows.filter((r) => {
    if (state.watch && !r.watchlist) return false;
    if (state.cat && (r.category ?? '(none)') !== state.cat) return false;
    if (state.chain && !r.chains.includes(state.chain)) return false;
    if (state.verdict && r.verdict.tier !== state.verdict) return false;
    if (q && !`${r.name} ${r.slug} ${r.category ?? ''} ${r.chains.join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const by = {
    rank: (a, b) => a.rank - b.rank,
    tvl: (a, b) => b.tvl_usd - a.tvl_usd,
    low: (a, b) => b.implied_low_usd - a.implied_low_usd,
    change: (a, b) => (b.change_7d ?? -1e9) - (a.change_7d ?? -1e9),
    age: (a, b) => (b.age_days ?? -1) - (a.age_days ?? -1),
    gas: (a, b) => a.verdict.total_gas_usd - b.verdict.total_gas_usd || a.rank - b.rank,
  }[state.sort];
  return rows.sort(by);
}

function rowHtml(r) {
  const left = logPos(r.implied_low_usd);
  const width = Math.max(1.5, logPos(r.implied_high_usd) - left);
  const dot = logPos(r.implied_value_usd);
  return `<tr data-slug="${esc(r.slug)}" class="${r.rank <= 3 ? 'top3' : ''}" tabindex="0">
    <td class="num rank">${r.rank}</td>
    <td><span class="pname">${esc(r.name)}</span>${r.watchlist ? '<span class="badge watch">watchlist</span>' : ''}${r.caution ? '<span class="badge caution">verify product</span>' : ''}<span class="pslug">${esc(r.slug)}</span></td>
    <td class="cat">${esc(r.category ?? '—')}</td>
    <td class="num">${money(r.tvl_usd)}</td>
    <td class="num">${pct(r.change_7d)}</td>
    <td class="num">${ageText(r.age_days)}</td>
    <td><span class="imp">${money(r.implied_value_usd)}</span> <span class="rangelab">${money(r.implied_low_usd)} – ${money(r.implied_high_usd)}</span>
      <div class="rangebar"><div class="span" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></div><div class="dot" style="left:${dot.toFixed(1)}%"></div></div></td>
    <td class="num">${money(r.implied_low_usd)}</td>
    <td><span class="verdict ${verdictClass(r.verdict.tier)}">${esc(r.verdict.tier)}</span></td>
    <td class="num">$${r.verdict.total_gas_usd}</td>
  </tr>`;
}

function renderBoard() {
  const rows = visibleRows();
  $('rows').innerHTML = rows.map(rowHtml).join('') || '<tr><td colspan="10" style="color:var(--muted)">No protocol matches these filters.</td></tr>';
  $('count').textContent = `Showing ${rows.length} of ${D.rows.length} ranked protocols`;
  document.querySelectorAll('#rows tr[data-slug]').forEach((tr) => {
    const open = () => { location.hash = `detail=${tr.dataset.slug}`; };
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  });
}

// ------------------------------------------------------------ detail

function renderDetail(r) {
  const m = r.model;
  const cat = D.categories.find((c) => c.category === (r.category ?? '(none)'));
  const breakdown =
`log(implied) = a + b·log(TVL) + effect(category)
             = ${m.a.toFixed(2)} + ${m.log_tvl_term.toFixed(2)} + (${m.category_effect >= 0 ? '+' : ''}${m.category_effect.toFixed(2)})
             = ${(m.a + m.log_tvl_term + m.category_effect).toFixed(2)}  →  ${moneyFull(r.implied_value_usd)}
80% held-out range: ${moneyFull(r.implied_low_usd)} – ${moneyFull(r.implied_high_usd)}  (×/÷ ${D.validation.interval_factor.toFixed(1)})
category effect from ${m.category_peers} peer${m.category_peers === 1 ? '' : 's'}, shrunk by k=${D.fitted.shrinkage_k}${cat && cat.median_peer_ratio !== null ? ` · median peer mcap/TVL ${cat.median_peer_ratio.toFixed(2)}` : ''}`;
  const ageRate = r.token_record_age
    ? `<div><span class="k">Peer record · age cohort</span><span class="v">${r.token_record_age.rate.with_token}/${r.token_record_age.rate.n} record a token (${esc(r.token_record_age.label)})</span></div>` : '';
  $('detail').innerHTML = `
  <div class="detail-head">
    <h2>#${r.rank} ${esc(r.name)}</h2>
    ${r.watchlist ? '<span class="badge watch">watchlist</span>' : ''}${r.caution ? '<span class="badge caution">verify product</span>' : ''}
    <span class="slug">${esc(r.slug)} · records no token in the snapshot</span>
    <button class="back" id="back" type="button">← Back to board</button>
  </div>
  <div class="detail-grid">
    <div>
      <div class="facts">
        <div><span class="k">Implied value</span><span class="v">${money(r.implied_value_usd)}</span></div>
        <div><span class="k">80% range</span><span class="v">${money(r.implied_low_usd)} – ${money(r.implied_high_usd)}</span></div>
        <div><span class="k">TVL</span><span class="v">${moneyFull(r.tvl_usd)}</span></div>
        <div><span class="k">7-day change</span><span class="v">${r.change_7d === null ? 'not reported' : `${r.change_7d >= 0 ? '+' : '−'}${Math.abs(r.change_7d).toFixed(1)}%`}</span></div>
        <div><span class="k">Category</span><span class="v">${esc(r.category ?? '—')}</span></div>
        <div><span class="k">Chains</span><span class="v">${esc(r.chains.join(', ') || '—')}</span></div>
        <div><span class="k">Listed by DefiLlama</span><span class="v">${esc(r.listed_at ?? 'not reported')}${r.age_days !== null ? ` · ${r.age_days} days` : ''}</span></div>
        <div><span class="k">Peer record · category</span><span class="v">${r.token_record_category.with_token}/${r.token_record_category.n} record a token</span></div>
        ${ageRate}
        <div><span class="k">Qualifying cost</span><span class="v">≈ $${r.verdict.total_gas_usd} gas · $${r.verdict.capital_usd} parked ${r.verdict.hold_days}d</span></div>
      </div>
      <h3>Model breakdown — every term fitted, none hand-set</h3>
      <div class="breakdown">${esc(breakdown)}</div>
      <h3>Costed verdict</h3>
      <div class="verdictbox">
        <span class="verdict ${verdictClass(r.verdict.tier)}">${esc(r.verdict.tier)}</span>
        <b style="color:#fff"> ${r.verdict.points} points</b>
        <span style="color:var(--muted)"> — gas ≈ $${r.verdict.gas_per_tx_usd}/tx on ${esc(r.chains[0] ?? 'its chain')} × ${r.verdict.weeks} weekly actions + setup and claim; $${r.verdict.capital_usd} capital parked for ${r.verdict.hold_days} days. Against the implied low end of ${money(r.implied_low_usd)}, qualifying gas is ${r.verdict.total_gas_usd > 0 ? `${(r.implied_low_usd / r.verdict.total_gas_usd).toLocaleString('en-US', { maximumFractionDigits: 0 })}×` : '—'} covered; the unknown is allocation share, not cost.</span>
        <ul>${r.verdict.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      </div>
    </div>
    <div>
      <h3>Farm plan — seven steps, priced</h3>
      <ol class="plan">${r.farm_plan.map((s) => `<li>${esc(s.text)}<span class="meta">Cost: ${esc(s.cost)} · Time: ${esc(s.time)}</span></li>`).join('')}</ol>
      <p style="color:var(--faint);font-size:12.5px">Fee levels, capital tiers and hold windows are planning assumptions stated in the model source; check the protocol’s own rewards page before depositing, and claim only from links it publishes.</p>
    </div>
  </div>`;
  $('back').addEventListener('click', () => { location.hash = ''; });
}

// ------------------------------------------------------------ peers + categories

function renderPeers() {
  const showcase = D.peers_showcase.map((p) =>
    `<tr><td>${esc(p.name)}<span class="pslug">${esc(p.note)}</span></td><td>${money(p.tvl_usd)}</td><td>${money(p.mcap_usd)}</td><td>${money(p.predicted_usd)}</td><td>${p.log_error >= 0 ? '+' : '−'}${Math.abs(p.log_error).toFixed(2)}</td></tr>`).join('');
  const cats = D.categories.slice(0, 14).map((c) =>
    `<tr><td>${esc(c.category)}</td><td>${c.effect >= 0 ? '+' : '−'}${Math.abs(c.effect).toFixed(2)}</td><td>${c.peers}</td><td>${c.median_peer_ratio === null ? '—' : c.median_peer_ratio.toFixed(2)}</td><td>${c.token_record.with_token}/${c.token_record.n}</td><td>${c.board_rows}</td></tr>`).join('');
  $('peers').innerHTML = `
  <div class="panel">
    <h2>Already trades — peers the model was fitted on</h2>
    <table class="mini"><tr><th>Peer</th><th>TVL</th><th>Realised mcap</th><th>Model</th><th>Log err</th></tr>${showcase}</table>
    <p>These protocols record a token, so they are never ranked; they are the evidence. Typical peers, the largest peers and the model’s biggest misses are all labelled — exchange tokens sit far above their TVL line, and the model says so instead of hiding them.</p>
  </div>
  <div class="panel">
    <h2>Category effects — fitted, shrunk, counted</h2>
    <table class="mini"><tr><th>Category</th><th>Effect</th><th>Peers</th><th>Median mcap/TVL</th><th>Record a token</th><th>Board rows</th></tr>${cats}</table>
    <p>Effect = Σ peer residuals / (peers + ${D.fitted.shrinkage_k}). A category with one peer moves the board by at most a seventh of its residual, and every detail view shows the peer count behind its effect. “Record a token” is the snapshot cross-section, not a launch probability.</p>
  </div>`;
}

// ------------------------------------------------------------ wiring + hash routing

function fillSelects() {
  const cats = [...new Set(D.rows.map((r) => r.category ?? '(none)'))].sort();
  $('cat').innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
  const chains = [...new Set(D.rows.flatMap((r) => r.chains))].sort();
  $('chain').innerHTML = '<option value="">All chains</option>' + chains.map((c) => `<option>${esc(c)}</option>`).join('');
}

function applyHash() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  state.detail = params.get('detail');
  state.watch = params.get('watchlist') === '1';
  state.cat = params.get('cat') || '';
  state.chain = params.get('chain') || '';
  state.verdict = params.get('verdict') || '';
  state.q = params.get('q') || '';
  state.sort = params.get('sort') || 'rank';
  $('q').value = state.q;
  $('cat').value = state.cat;
  $('chain').value = state.chain;
  $('verdict').value = state.verdict;
  $('watchonly').checked = state.watch;
  $('sort').value = state.sort;
  const detailRow = state.detail ? D.rows.find((r) => r.slug === state.detail) : null;
  const inDetail = detailRow !== undefined && detailRow !== null;
  $('detail').hidden = !inDetail;
  $('boardwrap').style.display = inDetail ? 'none' : '';
  $('validation').style.display = inDetail ? 'none' : '';
  $('controls').style.display = inDetail ? 'none' : '';
  $('peers').style.display = inDetail ? 'none' : '';
  if (inDetail) renderDetail(detailRow);
  else renderBoard();
  window.scrollTo(0, 0);
}

function bindControls() {
  $('q').addEventListener('input', (e) => { state.q = e.target.value; renderBoard(); });
  $('cat').addEventListener('change', (e) => { state.cat = e.target.value; renderBoard(); });
  $('chain').addEventListener('change', (e) => { state.chain = e.target.value; renderBoard(); });
  $('verdict').addEventListener('change', (e) => { state.verdict = e.target.value; renderBoard(); });
  $('watchonly').addEventListener('change', (e) => { state.watch = e.target.checked; renderBoard(); });
  $('sort').addEventListener('change', (e) => { state.sort = e.target.value; renderBoard(); });
  $('reset').addEventListener('click', () => { location.hash = ''; });
  window.addEventListener('hashchange', applyHash);
}

renderHeader();
renderValidation();
renderPeers();
fillSelects();
bindControls();
applyHash();
