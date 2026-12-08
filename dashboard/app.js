'use strict';
// Launch Radar v3 dashboard: renders window.RADAR (written by main.ts
// from the same board as board.json). Static page, no network.

const R = window.RADAR;
const $ = (id) => document.getElementById(id);

const money = (v) => {
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
  return '$' + Math.round(v).toLocaleString('en-US');
};
const moneyFull = (v) => '$' + Math.round(v).toLocaleString('en-US');
const pct = (v) => Math.round(v * 100) + '%';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const verdictClass = (v) => ({ 'Farm first': 'v-farm', 'Worth farming': 'v-worth', Speculative: 'v-spec', 'Skip for now': 'v-skip' }[v] || '');

// ------------------------------------------------------------ integrity strip
(function renderIntegrity() {
  const it = R.integrity;
  const dropped = it.exclusions.reduce((s, e) => s + e.count, 0);
  const exclText = it.exclusions.map((e) => `${e.count} ${e.reason}`).join('; ');
  $('integrity').innerHTML = `
    <div class="stat"><div class="big">${it.watchlistCovered}/${it.watchlistTotal}</div><div class="lab">watchlist coverage</div><div class="sub2">Every watchlist slug is ranked; the floor is a floor, never a ceiling.</div></div>
    <div class="stat"><div class="big">${it.boardRows}</div><div class="lab">board rows ranked</div><div class="sub2">${it.belowFloor} of them sit below the ${money(it.floorUsd)} floor — earlier, thinner evidence, still ranked.</div></div>
    <div class="stat"><div class="big">${it.protocols}</div><div class="lab">protocols in the snapshot</div><div class="sub2">Frozen ${esc(it.asOf)} · ${esc(it.source.replace(/^DefiLlama \S+/, 'DefiLlama'))}</div></div>
    <div class="stat excl"><div class="big">${dropped} set aside</div><div class="lab">exclusions, with reasons</div><div class="sub2">${esc(exclText)}</div></div>
    <div class="stat"><div class="big">“records no token”</div><div class="lab">the board's entry rule</div><div class="sub2">Both gecko_id and symbol empty in this snapshot — a record statement, not a claim about the world.</div></div>`;
})();

// ------------------------------------------------------------ validation panel
(function renderValidation() {
  const v = R.validation;
  const m = R.meta;
  $('fitBadge').textContent = `fitted on ${v.peers} peers · a = ${v.a.toFixed(4)} · b = ${v.b.toFixed(4)}`;
  $('validationLede').innerHTML =
    `The value model is fitted on the snapshot's ${v.peers} launched peers (market cap &gt; 0, TVL &gt; 0) and scored held-out two ways, recomputed on every run. ` +
    `v3 shrinks category effects with k = ${m.shrinkK} where v2 used k = 6; on both protocols the stronger shrinkage predicts held-out peer market caps better, ` +
    `and both fitted variants beat the v1 hand-set constants by a wide margin. Lower median |log error| is better; Spearman is the rank correlation of predicted vs realised market cap.`;
  const row = (label, s, ref) => {
    const cls = s.median < ref.median ? 'win' : 'lose';
    return `<td class="${cls}">${s.median.toFixed(3)}</td><td>${s.spearman.toFixed(2)}</td>`;
  };
  const t = v.time, c = v.cv;
  $('validationTable').innerHTML = `
    <thead><tr><th>Protocol</th><th>v1 hand-set<br>median |log err|</th><th>Spearman</th><th>v2 (k = 6)<br>median |log err|</th><th>Spearman</th><th>v3 (k = 20)<br>median |log err|</th><th>Spearman</th><th>log-log only<br>median |log err|</th></tr></thead>
    <tbody>
      <tr><td>Time-split — ${v.timeTrain} older peers train, ${v.timeTest} younger test (${esc(v.timeBoundary)})</td>${row('t', t.v1, t.v3k20)}${row('t', t.v2k6, t.v3k20)}${row('t', t.v3k20, t.v2k6)}<td>${t.loglog.median.toFixed(3)}</td></tr>
      <tr><td>Five-fold CV — seed 11, pooled out-of-fold (n = ${c.v3k20.n})</td>${row('c', c.v1, c.v3k20)}${row('c', c.v2k6, c.v3k20)}${row('c', c.v3k20, c.v2k6)}<td>${c.loglog.median.toFixed(3)}</td></tr>
    </tbody>`;
  const top = v.offsets.slice(0, 3).map((o) => `${esc(o.category)} ${o.offset >= 0 ? '+' : ''}${o.offset.toFixed(2)} (${o.peers} peers)`).join(' · ');
  $('validationNotes').innerHTML = `
    <span><b>Interval:</b> 80% held-out q80 = ${c.v3k20.q80.toFixed(2)} in log space → ×/÷ ${v.intervalFactor.toFixed(1)} on every row.</span>
    <span><b>Largest category effects (k = 20):</b> ${top}.</span>
    <span><b>Token-record prior:</b> ${m.priorWith}/${m.priorN} = ${pct(m.priorRate)} of the universe records a token; each category rate is shrunk toward it with a prior of ${m.ratePrior}.</span>
    <span><b>Reading:</b> k = 6 overfit — its category effects chased noise in 128 peers. k = 20 keeps the effect and disciplines it.</span>`;
})();

// ------------------------------------------------------------ board
const state = { selected: R.rows[0] ? R.rows[0].slug : null };

(function fillCategories() {
  const sel = $('categoryFilter');
  sel.innerHTML = '<option value="">All categories</option>' +
    R.categories.map((c) => `<option value="${esc(c.category)}">${esc(c.category)} (${c.rows})</option>`).join('');
})();

function visibleRows() {
  const q = $('search').value.trim().toLowerCase();
  const cat = $('categoryFilter').value;
  const verdict = $('verdictFilter').value;
  const watchOnly = $('watchOnly').checked;
  const sortBy = $('sortBy').value;
  let rows = R.rows.filter((r) => {
    if (watchOnly && !r.watchlist) return false;
    if (cat && r.category !== cat) return false;
    if (verdict && r.verdict !== verdict) return false;
    if (q && !(r.name.toLowerCase().includes(q) || r.slug.toLowerCase().includes(q))) return false;
    return true;
  });
  const key = { ev: (r) => r.ev, implied: (r) => r.implied, rate: (r) => r.rateShrunk, tvl: (r) => r.tvl }[sortBy];
  rows = rows.slice().sort((x, y) => key(y) - key(x) || x.rank - y.rank);
  return rows;
}

function renderBoard() {
  const rows = visibleRows();
  $('rowCount').textContent = `${rows.length} of ${R.rows.length} protocols`;
  $('emptyState').hidden = rows.length > 0;
  $('boardBody').innerHTML = rows.map((r) => `
    <tr data-slug="${esc(r.slug)}" class="${r.slug === state.selected ? 'sel' : ''}">
      <td class="num">${r.rank}</td>
      <td><span class="pname">${esc(r.name)}</span>${r.watchlist ? '<span class="wtag">watchlist</span>' : ''}<br><span class="pslug">${esc(r.slug)}</span></td>
      <td class="cat">${esc(r.category)}</td>
      <td class="num">${money(r.tvl)}</td>
      <td class="num">${money(r.implied)}</td>
      <td><span class="ratetext">${r.tokenWith}/${r.tokenN} → ${pct(r.rateShrunk)}</span><span class="ratebar"><i style="width:${Math.round(r.rateShrunk * 100)}%"></i></span></td>
      <td class="num ev">${money(r.ev)}</td>
      <td class="num interval">${money(r.low)} – ${money(r.high)}</td>
      <td><span class="verdict ${verdictClass(r.verdict)}">${esc(r.verdict)}</span></td>
    </tr>`).join('');
  for (const tr of $('boardBody').querySelectorAll('tr')) {
    tr.addEventListener('click', () => {
      state.selected = tr.getAttribute('data-slug');
      renderBoard();
      renderDetail();
    });
  }
}

// ------------------------------------------------------------ detail
function renderDetail() {
  const r = R.rows.find((x) => x.slug === state.selected) || R.rows[0];
  if (!r) { $('detail').innerHTML = ''; return; }
  const v = R.validation;
  const age = r.ageDays === null ? 'age unknown (no listed_at)' : `${(r.ageDays / 365).toFixed(1)} years tracked (listed ${esc(r.listedAt)})`;
  const chg = r.change7d === null ? 'no 7-day change reported' : `${r.change7d >= 0 ? '+' : ''}${r.change7d.toFixed(1)}% TVL in 7 days`;
  $('detail').innerHTML = `
    <h2>${esc(r.name)}</h2>
    <div class="rankline">Rank <b>#${r.rank}</b> by expected value · ${esc(r.category)} · ${esc(r.chains.join(', ') || 'chain not listed')}${r.watchlist ? ' · <span class="wtag">watchlist</span>' : ''}<br>${age} · ${chg}</div>
    <span class="verdict ${verdictClass(r.verdict)}">${esc(r.verdict)}</span> <span class="ratetext">${r.points} points</span>
    <div class="dgrid">
      <div class="dcell"><div class="lab">Expected value</div><div class="val">${money(r.ev)}</div><div class="note">the ranking number: implied × shrunk token-record rate</div></div>
      <div class="dcell"><div class="lab">80% interval</div><div class="val">${money(r.low)} – ${money(r.high)}</div><div class="note">×/÷ ${v.intervalFactor.toFixed(1)} from held-out errors — wide on purpose</div></div>
      <div class="dcell"><div class="lab">Model implied</div><div class="val">${money(r.implied)}</div><div class="note">exp(${v.a.toFixed(2)} + ${v.b.toFixed(2)}·ln TVL ${r.catOffset >= 0 ? '+' : '−'} ${Math.abs(r.catOffset).toFixed(2)} category effect)</div></div>
      <div class="dcell"><div class="lab">TVL</div><div class="val">${money(r.tvl)}</div><div class="note">${moneyFull(r.tvl)} in the frozen snapshot</div></div>
      <div class="dcell"><div class="lab">Token record — ${esc(r.category)}</div><div class="val">${r.tokenWith}/${r.tokenN} → ${pct(r.rateShrunk)}</div><div class="note">raw ${pct(r.rateRaw)}, shrunk toward the ${pct(R.meta.priorRate)} universe rate (prior ${R.meta.ratePrior})</div></div>
      <div class="dcell"><div class="lab">Category evidence</div><div class="val">${r.catPeers} peer${r.catPeers === 1 ? '' : 's'}</div><div class="note">launched peers behind the ${r.catOffset >= 0 ? '+' : ''}${r.catOffset.toFixed(2)} log-value effect (k = ${R.meta.shrinkK})</div></div>
    </div>
    <h3>Why this verdict</h3>
    <ul class="reasons">${r.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    ${r.flags.length ? `<ul class="flags">${r.flags.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    <h3>Farm plan</h3>
    <ol class="steps">${r.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
    <p class="ratetext">Gas, capital and hold figures are labelled planning assumptions, not quotes. The token-record rate is a category record, not a launch probability.</p>`;
}

// ------------------------------------------------------------ footer + wiring
$('foot').innerHTML =
  `Launch Radar v3 · snapshot ${esc(R.meta.asOf)} · ${esc(R.meta.source)} · ` +
  `Verdicts: ${R.verdictCounts.map((c) => `${esc(c.verdict)} ${c.count}`).join(' · ')}. ` +
  `Board value published in board.json is expected value (model implied × shrunk category token-record rate), so the board is sorted by the number it prints. ` +
  `This page is a static render of one frozen snapshot; it makes no network requests and is not financial advice.`;

for (const id of ['search', 'categoryFilter', 'verdictFilter', 'sortBy', 'watchOnly']) {
  $(id).addEventListener('input', renderBoard);
  $(id).addEventListener('change', renderBoard);
}
renderBoard();
renderDetail();
