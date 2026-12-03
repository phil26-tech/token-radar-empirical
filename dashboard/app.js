(() => {
  'use strict';

  const RAW = window.RADAR_DATA;
  if (!RAW || !Array.isArray(RAW.rows)) return;

  const state = {
    scope: 'all',
    search: '',
    category: '',
    chain: '',
    sort: 'rank',
    selectedSlug: RAW.rows[0]?.slug ?? '',
    params: { ...RAW.params },
    rows: [],
  };

  const $ = (id) => document.getElementById(id);

  function fmtUsd(n) {
    if (n === null || n === undefined || !Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    if (abs >= 1e3) return `$${(n / 1e3).toFixed(0)}k`;
    return `$${Math.round(n)}`;
  }

  function fmtPct(v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '<span class="flat">—</span>';
    const sign = v > 0 ? '+' : '';
    const cls = v > 0.5 ? 'pos' : v < -0.5 ? 'neg' : 'flat';
    return `<span class="${cls}">${sign}${v.toFixed(1)}%</span>`;
  }

  function fmtAge(days) {
    if (days === null || days === undefined) return '—';
    if (days >= 365) return `${(days / 365).toFixed(1)}y`;
    return `${days}d`;
  }

  function esc(s) {
    return String(s)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  function clamp(x, lo, hi) {
    return Math.min(hi, Math.max(lo, x));
  }

  /** Recompute implied values live in the browser when sandbox sliders move, using the exact model formula. */
  function recomputeRows() {
    const p = state.params;
    const g = RAW.global_benchmarks;
    const k = p.bayes_prior_k;

    const computed = RAW.rows.map((r) => {
      const cb = RAW.category_benchmarks[r.category];
      const n = cb ? cb.peer_count : 0;
      const catMult = cb && cb.raw_median !== null ? (n * cb.raw_median + k * g.p50) / (n + k) : g.p50;
      const p25Mult = cb && cb.raw_p25 !== null ? (n * cb.raw_p25 + k * g.p25) / (n + k) : g.p25;
      const p75Mult = cb && cb.raw_p75 !== null ? (n * cb.raw_p75 + k * g.p75) / (n + k) : g.p75;

      const scaleMult = clamp(Math.pow(Math.max(1, r.tvl_usd) / p.scale_anchor_usd, p.scale_exponent), p.scale_min, p.scale_max);
      const momentumMult = r.change_7d === null ? 1 : 1 + p.momentum_weight * Math.tanh(r.change_7d / p.momentum_scale_pct);
      const effAge = r.age_days ?? p.unknown_age_days;
      const maturityMult = p.maturity_floor + (1 - p.maturity_floor) * (Math.min(effAge, p.maturity_cap_days) / p.maturity_cap_days);
      const chainMult = 1 + p.chain_log_weight * Math.log2(Math.max(1, r.chains.length));
      const adj = scaleMult * momentumMult * maturityMult * chainMult;
      const effMult = catMult * adj;
      const implied = Math.max(1, Math.round(r.tvl_usd * effMult));
      const bear = Math.max(1, Math.round(r.tvl_usd * p25Mult * adj));
      const bull = Math.max(implied, Math.round(r.tvl_usd * p75Mult * adj));
      const pool = Math.max(1, Math.round(implied * p.airdrop_share));
      const per1k = Math.round((pool / Math.max(1, r.tvl_usd / 1000)) * 100) / 100;

      return {
        ...r,
        implied_value_usd: implied,
        valuation: {
          ...r.valuation,
          category_mult: Math.round(catMult * 1e4) / 1e4,
          p25_mult: Math.round(p25Mult * 1e4) / 1e4,
          p75_mult: Math.round(p75Mult * 1e4) / 1e4,
          scale_mult: Math.round(scaleMult * 1e4) / 1e4,
          momentum_mult: Math.round(momentumMult * 1e4) / 1e4,
          maturity_mult: Math.round(maturityMult * 1e4) / 1e4,
          chain_mult: Math.round(chainMult * 1e4) / 1e4,
          effective_mult: Math.round(effMult * 1e4) / 1e4,
          bear_value_usd: bear,
          bull_value_usd: bull,
          airdrop_pool_usd: pool,
          est_airdrop_per_1k: per1k,
        },
      };
    });

    computed.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
    computed.forEach((r, idx) => { r.rank = idx + 1; });
    state.rows = computed;
  }

  function populateFilters() {
    const cats = [...new Set([...RAW.rows.map((r) => r.category), ...RAW.live_peers.map((p) => p.category)])].sort();
    const chains = [...new Set([...RAW.rows.flatMap((r) => r.chains), ...RAW.live_peers.flatMap((p) => p.chains)])].sort();
    $('cat-select').innerHTML = '<option value="">All Categories</option>' + cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    $('chain-select').innerHTML = '<option value="">All Chains</option>' + chains.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  }

  function renderHeaderAndKpis() {
    const s = RAW.summary;
    const g = RAW.global_benchmarks;
    const totalImplied = state.rows.reduce((acc, r) => acc + r.implied_value_usd, 0);
    const totalBear = state.rows.reduce((acc, r) => acc + r.valuation.bear_value_usd, 0);
    const totalBull = state.rows.reduce((acc, r) => acc + r.valuation.bull_value_usd, 0);
    const totalTvl = state.rows.reduce((acc, r) => acc + r.tvl_usd, 0);
    const bestYield = [...state.rows].sort((a, b) => b.valuation.est_airdrop_per_1k - a.valuation.est_airdrop_per_1k)[0];

    $('meta-line').textContent = `Snapshot ${RAW.as_of} · ${s.total_snapshot} protocols indexed · ${s.ranked_count} pre-token ranked (${s.watchlist_count} watchlist ≥ ${fmtUsd(RAW.floor_usd)} + ${s.early_count} early radar) · ${s.live_peer_count} live-token comps separated`;
    $('badge-peers').textContent = `${s.live_peer_count} Live Peers · P50 ${g.p50.toFixed(2)}x`;
    $('badge-watchlist').textContent = `Watchlist ${s.watchlist_count}/${s.watchlist_count} Covered`;
    $('model-footnote').textContent = `Global non-CEX peer distribution (n=${g.peer_count}): P25 ${g.p25.toFixed(2)}x · Median ${g.p50.toFixed(2)}x · P75 ${g.p75.toFixed(2)}x. Sparse categories shrink toward global median via Empirical Bayes (k=${state.params.bayes_prior_k}).`;

    $('cnt-all').textContent = String(state.rows.length);
    $('cnt-wl').textContent = String(state.rows.filter((r) => r.in_watchlist).length);
    $('cnt-early').textContent = String(state.rows.filter((r) => !r.in_watchlist).length);
    $('cnt-mom').textContent = String(state.rows.filter((r) => r.change_7d !== null && r.change_7d > 5).length);
    $('cnt-live').textContent = String(RAW.live_peers.length);

    $('kpi-grid').innerHTML = `
      <div class="kpi-card accent-emerald">
        <div class="kpi-label">Pre-Token Radar Coverage</div>
        <div class="kpi-value">${state.rows.length}</div>
        <div class="kpi-sub">${s.watchlist_count} Watchlist + ${s.early_count} Early (&lt;$50M)</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Aggregate Implied Launch Value</div>
        <div class="kpi-value">${fmtUsd(totalImplied)}</div>
        <div class="kpi-sub">IQR band ${fmtUsd(totalBear)} – ${fmtUsd(totalBull)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Tracked Pre-Token TVL</div>
        <div class="kpi-value">${fmtUsd(totalTvl)}</div>
        <div class="kpi-sub">Blended multiple ${(totalImplied / Math.max(1, totalTvl)).toFixed(2)}x TVL</div>
      </div>
      <div class="kpi-card accent-emerald">
        <div class="kpi-label">Empirical Live-Peer Median</div>
        <div class="kpi-value">${g.p50.toFixed(2)}x</div>
        <div class="kpi-sub">Fitted on ${g.peer_count} non-CEX live tokens</div>
      </div>
      <div class="kpi-card accent-amber">
        <div class="kpi-label">Top Est. Airdrop / $1k TVL</div>
        <div class="kpi-value">$${Math.round(bestYield.valuation.est_airdrop_per_1k)}</div>
        <div class="kpi-sub">${esc(bestYield.name)} (${Math.round(state.params.airdrop_share * 100)}% pool)</div>
      </div>
    `;
  }

  function renderCategoryChart() {
    const byCat = new Map();
    for (const r of state.rows) {
      let item = byCat.get(r.category);
      if (!item) {
        item = { cat: r.category, implied: 0, tvl: 0, count: 0, mult: r.valuation.category_mult, peers: r.valuation.category_peer_count };
        byCat.set(r.category, item);
      }
      item.implied += r.implied_value_usd;
      item.tvl += r.tvl_usd;
      item.count++;
    }
    const top = [...byCat.values()].sort((a, b) => b.implied - a.implied).slice(0, 7);
    const maxV = Math.max(1, top[0]?.implied ?? 1);
    const W = 640;
    const rowH = 29;
    const H = top.length * rowH + 10;

    const bars = top.map((d, i) => {
      const y = i * rowH + 6;
      const bw = Math.max(4, Math.round((d.implied / maxV) * 304));
      const label = d.cat.length > 17 ? `${d.cat.slice(0, 16)}…` : d.cat;
      return `
        <g transform="translate(0,${y})">
          <text x="0" y="15" font-size="11.5" font-weight="600" fill="#111827">${esc(label)}</text>
          <text x="172" y="15" font-size="10.5" fill="#6b7280" text-anchor="end">${d.count} prot.</text>
          <rect x="180" y="4" width="304" height="14" rx="2" fill="#efeae0"/>
          <rect x="180" y="4" width="${bw}" height="14" rx="2" fill="${i === 0 ? '#0f1722' : '#0d6e5d'}"/>
          <text x="492" y="15" font-size="11" font-family="ui-monospace,monospace" font-weight="700" fill="#111827">${fmtUsd(d.implied)}</text>
          <text x="638" y="15" font-size="10.5" font-family="ui-monospace,monospace" fill="#6b7280" text-anchor="end">${d.mult.toFixed(2)}x (n=${d.peers})</text>
        </g>
      `;
    }).join('');

    $('category-chart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Top categories by implied launch value">${bars}</svg>`;
  }

  function getFilteredPreToken() {
    const q = state.search.trim().toLowerCase();
    let list = state.rows.filter((r) => {
      if (state.scope === 'watchlist' && !r.in_watchlist) return false;
      if (state.scope === 'early' && r.in_watchlist) return false;
      if (state.scope === 'momentum' && (r.change_7d === null || r.change_7d <= 5)) return false;
      if (state.category && r.category !== state.category) return false;
      if (state.chain && !r.chains.includes(state.chain)) return false;
      if (q) {
        const hay = `${r.name} ${r.slug} ${r.category} ${r.chains.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sortKey = state.sort;
    list = [...list].sort((a, b) => {
      if (sortKey === 'tvl') return b.tvl_usd - a.tvl_usd;
      if (sortKey === 'mult') return b.valuation.effective_mult - a.valuation.effective_mult;
      if (sortKey === 'yield') return b.valuation.est_airdrop_per_1k - a.valuation.est_airdrop_per_1k;
      if (sortKey === 'change') return (b.change_7d ?? -9999) - (a.change_7d ?? -9999);
      if (sortKey === 'age') return (b.age_days ?? -1) - (a.age_days ?? -1);
      return a.rank - b.rank;
    });
    return list;
  }

  function getFilteredLive() {
    const q = state.search.trim().toLowerCase();
    return RAW.live_peers.filter((p) => {
      if (state.category && p.category !== state.category) return false;
      if (state.chain && !p.chains.includes(state.chain)) return false;
      if (q) {
        const hay = `${p.name} ${p.slug} ${p.symbol ?? ''} ${p.category} ${p.chains.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderTable() {
    const isLive = state.scope === 'live';
    $('workbench').classList.toggle('live-mode', isLive);

    if (isLive) {
      const peers = getFilteredLive();
      $('filter-status').textContent = `Live-Token Peer Comps (excluded from pre-token ranking): showing ${peers.length} of ${RAW.live_peers.length} non-CEX protocols reporting both live market cap and TVL.`;
      $('table-head').innerHTML = `<tr>
        <th>#</th><th>Live-Token Protocol</th><th>Category</th><th>Chains</th>
        <th class="num">Live Market Cap</th><th class="num">TVL</th><th class="num">MCAP / TVL</th><th class="num">7d Δ</th>
      </tr>`;
      $('table-body').innerHTML = peers.map((p, idx) => `
        <tr>
          <td class="rank-num">${idx + 1}</td>
          <td><div class="proto-name">${esc(p.name)} ${p.symbol ? `<span class="pill pill-cat">${esc(p.symbol)}</span>` : ''}</div><div class="proto-meta">${esc(p.slug)}</div></td>
          <td><span class="pill pill-cat">${esc(p.category)}</span></td>
          <td>${esc(p.chains.slice(0, 3).join(', '))}${p.chains.length > 3 ? ` +${p.chains.length - 3}` : ''}</td>
          <td class="num"><span class="val-main">${fmtUsd(p.mcap_usd)}</span></td>
          <td class="num">${fmtUsd(p.tvl_usd)}</td>
          <td class="num"><span class="val-main">${p.ratio.toFixed(2)}x</span></td>
          <td class="num">${fmtPct(p.change_7d)}</td>
        </tr>
      `).join('');
      return;
    }

    const list = getFilteredPreToken();
    const sumImplied = list.reduce((a, r) => a + r.implied_value_usd, 0);
    const sumTvl = list.reduce((a, r) => a + r.tvl_usd, 0);
    $('filter-status').textContent = `Showing ${list.length} of ${state.rows.length} pre-token protocols · Filtered Implied Value ${fmtUsd(sumImplied)} · Filtered TVL ${fmtUsd(sumTvl)}`;

    if (list.length > 0 && !list.some((r) => r.slug === state.selectedSlug)) {
      state.selectedSlug = list[0].slug;
    }

    $('table-head').innerHTML = `<tr>
      <th>Rank</th><th>Protocol</th><th class="num">Implied Value</th><th class="num">TVL</th>
      <th class="num">Mult</th><th class="num">7d Δ</th><th class="num">Age</th><th class="num">Est./$1k</th>
    </tr>`;

    $('table-body').innerHTML = list.map((r) => {
      const sel = r.slug === state.selectedSlug ? ' class="selected"' : '';
      const tierPill = r.in_watchlist ? '<span class="pill pill-wl">WATCHLIST</span>' : '<span class="pill pill-early">EARLY</span>';
      const chainsText = r.chains.slice(0, 2).join(', ') + (r.chains.length > 2 ? ` +${r.chains.length - 2}` : '');
      return `
        <tr data-slug="${esc(r.slug)}"${sel}>
          <td class="rank-num">#${r.rank}</td>
          <td>
            <div class="proto-name">${esc(r.name)} ${tierPill}</div>
            <div class="proto-meta"><span class="pill pill-cat">${esc(r.category)}</span><span>${esc(chainsText)}</span></div>
          </td>
          <td class="num"><span class="val-main">${fmtUsd(r.implied_value_usd)}</span><span class="val-sub">${fmtUsd(r.valuation.bear_value_usd)}–${fmtUsd(r.valuation.bull_value_usd)}</span></td>
          <td class="num">${fmtUsd(r.tvl_usd)}</td>
          <td class="num">${r.valuation.effective_mult.toFixed(2)}x</td>
          <td class="num">${fmtPct(r.change_7d)}</td>
          <td class="num">${fmtAge(r.age_days)}</td>
          <td class="num"><span class="val-main">$${Math.round(r.valuation.est_airdrop_per_1k)}</span></td>
        </tr>
      `;
    }).join('');

    renderDetail();
  }

  function renderRangeSvg(implied, v) {
    const hi = Math.max(v.bull_value_usd, implied, 1);
    const pBear = Math.round((v.bear_value_usd / hi) * 320);
    const pBase = Math.round((implied / hi) * 320);
    return `
      <svg viewBox="0 0 360 44" role="img" aria-label="Bear to Bull valuation band">
        <rect x="20" y="16" width="320" height="8" rx="4" fill="#ece7db"/>
        <rect x="${20 + pBear}" y="16" width="${Math.max(6, 320 - pBear)}" height="8" rx="4" fill="#a7d7cc"/>
        <circle cx="${20 + pBear}" cy="20" r="4" fill="#6b7280"/>
        <circle cx="${20 + pBase}" cy="20" r="6" fill="#0d6e5d"/>
        <circle cx="340" cy="20" r="4" fill="#0f1722"/>
        <text x="20" y="11" font-size="9.5" font-family="ui-monospace,monospace" fill="#6b7280">Bear P25 ${fmtUsd(v.bear_value_usd)}</text>
        <text x="${clamp(20 + pBase, 72, 288)}" y="39" font-size="10" font-family="ui-monospace,monospace" font-weight="700" fill="#0d6e5d" text-anchor="middle">Base P50 ${fmtUsd(implied)}</text>
        <text x="340" y="11" font-size="9.5" font-family="ui-monospace,monospace" fill="#111827" text-anchor="end">Bull P75 ${fmtUsd(v.bull_value_usd)}</text>
      </svg>
    `;
  }

  function renderDetail() {
    const r = state.rows.find((x) => x.slug === state.selectedSlug) ?? state.rows[0];
    if (!r) {
      $('detail-panel').innerHTML = '<p>No protocol matches the current filter.</p>';
      return;
    }
    const v = r.valuation;
    const cb = RAW.category_benchmarks[r.category];
    const peers = (cb?.top_peers ?? []).slice(0, 3);
    const fs = r.farm_summary;

    const peersHtml = peers.length > 0
      ? `<table class="peer-mini">
          <thead><tr><th>Live Peer (${esc(r.category)})</th><th class="num">TVL</th><th class="num">Mcap</th><th class="num">Ratio</th></tr></thead>
          <tbody>${peers.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${fmtUsd(p.tvl_usd)}</td><td class="num">${fmtUsd(p.mcap_usd)}</td><td class="num">${p.ratio.toFixed(2)}x</td></tr>`).join('')}</tbody>
        </table>`
      : `<p class="panel-sub">No live-token peers in ${esc(r.category)}; model uses global non-CEX median (${v.global_median.toFixed(2)}x).</p>`;

    const stepsHtml = r.farm_plan.map((st, idx) => `
      <div class="step-card">
        <div class="step-title">${idx + 1}. ${esc(st.title)}</div>
        <div class="step-body">${esc(st.action)}</div>
        <div class="step-meta">
          <span class="step-cost">Cost: ${esc(st.cost)}</span>
          <span class="step-time">Time: ${esc(st.time)}</span>
        </div>
        <div class="step-risk">Risk check: ${esc(st.risk)}</div>
      </div>
    `).join('');

    $('detail-panel').innerHTML = `
      <div class="detail-head">
        <div class="detail-title-row">
          <h2>${esc(r.name)}</h2>
          <span class="detail-rank">Rank #${r.rank}</span>
        </div>
        <div class="detail-tags">
          <span class="pill ${r.in_watchlist ? 'pill-wl' : 'pill-early'}">${esc(r.tier.toUpperCase())}</span>
          <span class="pill pill-cat">${esc(r.category)}</span>
          <span class="pill pill-cat">${esc(r.chains.join(' · '))}</span>
          <span class="pill pill-cat">Listed: ${esc(r.listed_at ?? 'Unreported')} (${fmtAge(r.age_days)})</span>
        </div>
      </div>

      <div class="detail-kpis">
        <div class="mini-box"><div class="lbl">Implied Launch Value</div><div class="val">${fmtUsd(r.implied_value_usd)}</div></div>
        <div class="mini-box"><div class="lbl">Snapshot TVL / 7d Δ</div><div class="val">${fmtUsd(r.tvl_usd)} <span style="font-size:11px">${fmtPct(r.change_7d)}</span></div></div>
        <div class="mini-box"><div class="lbl">Est. Airdrop (${Math.round(state.params.airdrop_share * 100)}%)</div><div class="val">${fmtUsd(v.airdrop_pool_usd)} <span style="font-size:11px;color:#0d6e5d">($${Math.round(v.est_airdrop_per_1k)}/k)</span></div></div>
      </div>

      <div class="section-label"><span>Valuation Band &amp; Factor Decomposition</span><span class="tag-mono">${v.effective_mult.toFixed(2)}x TVL</span></div>
      <div class="svg-host">${renderRangeSvg(r.implied_value_usd, v)}</div>
      <div class="factors-grid">
        <div class="factor-cell"><div class="fl">Cat Bayes</div><div class="fv">${v.category_mult.toFixed(2)}x</div></div>
        <div class="factor-cell"><div class="fl">Scale</div><div class="fv">${v.scale_mult.toFixed(2)}x</div></div>
        <div class="factor-cell"><div class="fl">7d Mom.</div><div class="fv">${v.momentum_mult.toFixed(2)}x</div></div>
        <div class="factor-cell"><div class="fl">Maturity</div><div class="fv">${v.maturity_mult.toFixed(2)}x</div></div>
        <div class="factor-cell"><div class="fl">Chains</div><div class="fv">${v.chain_mult.toFixed(2)}x</div></div>
      </div>

      <div class="section-label"><span>Empirical Live-Token Peer Comps</span><span class="tag-mono">n=${v.category_peer_count} peers</span></div>
      ${peersHtml}

      <div class="section-label"><span>Actionable Farm Plan (5 Steps)</span><span class="tag-mono">${esc(fs.primary_chain)}</span></div>
      <div class="farm-summary-bar">
        <span class="farm-chip">Capital: $${fs.recommended_capital_usd.toLocaleString('en-US')}</span>
        <span class="farm-chip">Est. Gas: ~$${fs.est_gas_total_usd < 1 ? fs.est_gas_total_usd.toFixed(2) : Math.round(fs.est_gas_total_usd)}</span>
        <span class="farm-chip">Hold: ${fs.hold_days}d</span>
        <span class="farm-chip">Effort: ${fs.weekly_minutes}m/wk</span>
      </div>
      <div class="step-list">${stepsHtml}</div>
    `;
  }

  function refreshAll() {
    recomputeRows();
    renderHeaderAndKpis();
    renderCategoryChart();
    renderTable();
  }

  function wireEvents() {
    $('scope-tabs').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-scope]');
      if (!btn) return;
      state.scope = btn.dataset.scope;
      for (const b of $('scope-tabs').querySelectorAll('button')) b.classList.toggle('active', b === btn);
      renderTable();
    });

    $('search-input').addEventListener('input', (ev) => { state.search = ev.target.value; renderTable(); });
    $('cat-select').addEventListener('change', (ev) => { state.category = ev.target.value; renderTable(); });
    $('chain-select').addEventListener('change', (ev) => { state.chain = ev.target.value; renderTable(); });
    $('sort-select').addEventListener('change', (ev) => { state.sort = ev.target.value; renderTable(); });

    $('clear-filters').addEventListener('click', () => {
      state.search = '';
      state.category = '';
      state.chain = '';
      state.sort = 'rank';
      $('search-input').value = '';
      $('cat-select').value = '';
      $('chain-select').value = '';
      $('sort-select').value = 'rank';
      renderTable();
    });

    $('table-body').addEventListener('click', (ev) => {
      const tr = ev.target.closest('tr[data-slug]');
      if (!tr) return;
      state.selectedSlug = tr.dataset.slug;
      for (const row of $('table-body').querySelectorAll('tr')) row.classList.toggle('selected', row === tr);
      renderDetail();
    });

    $('toggle-sandbox').addEventListener('click', () => {
      $('analytics-strip').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    const bindSlider = (id, key, lblId, fmt, scale = 1) => {
      $(id).addEventListener('input', (ev) => {
        const val = Number(ev.target.value);
        state.params[key] = val / scale;
        $(lblId).textContent = fmt(val);
        refreshAll();
      });
    };
    bindSlider('sl-k', 'bayes_prior_k', 'val-k', (v) => String(v));
    bindSlider('sl-mom', 'momentum_weight', 'val-mom', (v) => v.toFixed(2));
    bindSlider('sl-mat', 'maturity_floor', 'val-mat', (v) => v.toFixed(2));
    bindSlider('sl-air', 'airdrop_share', 'val-air', (v) => `${v}%`, 100);

    $('reset-model').addEventListener('click', () => {
      state.params = { ...RAW.params };
      $('sl-k').value = String(RAW.params.bayes_prior_k);
      $('val-k').textContent = String(RAW.params.bayes_prior_k);
      $('sl-mom').value = String(RAW.params.momentum_weight);
      $('val-mom').textContent = RAW.params.momentum_weight.toFixed(2);
      $('sl-mat').value = String(RAW.params.maturity_floor);
      $('val-mat').textContent = RAW.params.maturity_floor.toFixed(2);
      $('sl-air').value = String(Math.round(RAW.params.airdrop_share * 100));
      $('val-air').textContent = `${Math.round(RAW.params.airdrop_share * 100)}%`;
      refreshAll();
    });
  }

  populateFilters();
  wireEvents();
  refreshAll();
})();
