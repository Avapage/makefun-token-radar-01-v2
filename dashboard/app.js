// Launch Radar v2 — the dashboard's rendering. Reads window.RADAR_DATA (written by
// main.ts from the sealed snapshot) and renders the board, the detail view, the
// already-trading list and the methodology from those numbers alone.
(function () {
  'use strict';
  var D = window.RADAR_DATA;
  if (!D) { document.body.innerHTML = '<p style="padding:40px">Radar data missing (data.js did not load).</p>'; return; }
  var meta = D.meta, rows = D.rows, live = D.live;

  function $(id) { return document.getElementById(id); }
  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(n >= 1e11 ? 0 : 2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return '$' + Math.round(n);
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function ageText(days) {
    if (days === null || days === undefined) return '—';
    if (days < 365) return days + 'd';
    var y = Math.floor(days / 365), m = Math.round((days % 365) / 30);
    return y + 'y' + (m ? ' ' + m + 'm' : '');
  }
  function sigClass(s) { return s >= 70 ? 'hi' : s >= 45 ? 'mid' : 'lo'; }

  // ---- header facts
  $('as-of').textContent = meta.as_of;
  $('f-asof').textContent = meta.as_of;
  $('m-count').textContent = meta.candidates;
  $('m-formula-note').textContent =
    'Priced from ' + meta.peer_count + ' tokenized peers in the same snapshot. Peer ratios winsorized to ' +
    meta.ratio_winsor[0] + '–' + meta.ratio_winsor[1] + ' (5th/95th percentiles); global median multiple ' +
    meta.global_median_multiple + '. ' + meta.signal_note + '.';

  // ---- stats strip
  var top = rows[0];
  $('stats').innerHTML =
    stat('Board rows', rows.length, meta.candidates + ' pre-token protocols') +
    stat('Watchlist covered', meta.watchlist_covered + ' / ' + meta.watchlist_total, 'every watchlist protocol ranked', 'cyan') +
    stat('Total implied value', money(meta.total_implied_usd), 'across the whole board', 'green') +
    stat('Top implied value', money(top.implied_value_usd), esc(top.name) + ' · rank 1', 'green');
  function stat(k, v, s, cls) {
    return '<div class="stat"><div class="k">' + k + '</div><div class="v ' + (cls || '') + '">' + v + '</div><div class="s">' + s + '</div></div>';
  }

  // ---- farm-next spotlight: top 3 by farm signal
  var bySignal = rows.slice().sort(function (a, b) { return b.farm_signal - a.farm_signal || b.implied_value_usd - a.implied_value_usd; }).slice(0, 3);
  $('spot-cards').innerHTML = bySignal.map(function (r, i) {
    var why = 'TVL ' + money(r.tvl_usd) + ' · ' + (r.change_7d === null ? 'no 7d change reported' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '% in 7d') +
      ' · ' + (r.age_days === null ? 'age unreported' : 'listed ' + ageText(r.age_days) + ' ago with no token') +
      ' · ' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + ', cheapest ' + esc(r.cheapest_chain) + '.';
    return '<div class="spot" data-slug="' + esc(r.slug) + '"><div class="rank">Farm next #' + (i + 1) + '</div>' +
      '<h3>' + esc(r.name) + '</h3><p class="why">' + why + '</p>' +
      '<div class="nums">Signal <b>' + r.farm_signal + '/100</b> · implied <b>' + money(r.implied_value_usd) + '</b> · about $' + r.est_cost_usd + ' to farm over ' + r.est_weeks + ' weeks</div></div>';
  }).join('');

  // ---- filters
  var cats = Array.from(new Set(rows.map(function (r) { return r.category; }))).sort();
  var chains = Array.from(new Set(rows.flatMap(function (r) { return r.chains; }))).sort();
  $('f-category').innerHTML = '<option value="">All categories</option>' + cats.map(function (c) { return '<option>' + esc(c === null ? '(no category)' : c) + '</option>'; }).join('');
  $('f-chain').innerHTML = '<option value="">All chains</option>' + chains.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');

  var params = new URLSearchParams(window.location.search);
  var state = {
    q: params.get('q') || '',
    category: params.get('category') || '',
    chain: params.get('chain') || '',
    watchlist: params.get('watchlist') === '1',
    sort: params.get('sort') || 'value',
  };
  $('q').value = state.q;
  $('f-category').value = state.category === '(no category)' ? '(no category)' : state.category;
  $('f-chain').value = state.chain;
  $('f-watchlist').checked = state.watchlist;
  $('f-sort').value = state.sort;

  function visible() {
    var q = state.q.trim().toLowerCase();
    var list = rows.filter(function (r) {
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      if (state.category && (r.category || '(no category)') !== state.category) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.watchlist && !r.watchlist) return false;
      return true;
    });
    var sorters = {
      value: function (a, b) { return b.implied_value_usd - a.implied_value_usd; },
      signal: function (a, b) { return b.farm_signal - a.farm_signal || b.implied_value_usd - a.implied_value_usd; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      growth: function (a, b) { return (b.change_7d === null ? -Infinity : b.change_7d) - (a.change_7d === null ? -Infinity : a.change_7d); },
      age: function (a, b) { return (b.age_days === null ? -1 : b.age_days) - (a.age_days === null ? -1 : a.age_days); },
    };
    return list.sort(sorters[state.sort] || sorters.value);
  }

  function renderBoard() {
    var list = visible();
    $('count').textContent = list.length + ' of ' + rows.length + ' shown';
    $('rows').innerHTML = list.map(function (r) {
      var chg = r.change_7d === null ? '<span class="muted">—</span>' :
        '<span class="' + (r.change_7d >= 0 ? 'pos' : 'neg') + '">' + (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%</span>';
      return '<tr data-slug="' + esc(r.slug) + '">' +
        '<td class="num">' + r.rank + '</td>' +
        '<td><span class="name">' + esc(r.name) + '</span> <span class="slug">' + esc(r.slug) + '</span>' +
        (r.watchlist ? ' <span class="pill">watchlist</span>' : '') + '</td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + chg + '</td>' +
        '<td class="num">' + ageText(r.age_days) + '</td>' +
        '<td class="num">' + r.multiple.toFixed(2) + '×</td>' +
        '<td class="num val">' + money(r.implied_value_usd) + '</td>' +
        '<td class="num sig ' + sigClass(r.farm_signal) + '">' + r.farm_signal + '</td></tr>';
    }).join('');
  }

  // ---- detail view: recomputes the working from the row's own factors
  var selected = null;
  function openDetail(slug) {
    var r = rows.find(function (x) { return x.slug === slug; });
    if (!r) return;
    selected = slug;
    document.querySelectorAll('#rows tr.sel').forEach(function (tr) { tr.classList.remove('sel'); });
    var tr = document.querySelector('#rows tr[data-slug="' + slug + '"]');
    if (tr) tr.classList.add('sel');
    $('detail').hidden = false;
    $('d-name').textContent = '#' + r.rank + ' ' + r.name;
    $('d-sub').textContent = r.slug + ' · ' + (r.category || 'no category') + ' · ' + r.chains.join(', ') +
      ' · TVL ' + money(r.tvl_usd) + ' · ' + (r.watchlist ? 'on the snapshot watchlist' : 'below the watchlist floor, found early') +
      ' · records no token';
    var step = function (label, formula, value) {
      return '<tr><td><span class="k">' + label + '</span><br>' + formula + '</td><td>' + value + '</td></tr>';
    };
    $('d-working').innerHTML =
      step('TVL', 'the snapshot\u2019s own figure', money(r.tvl_usd)) +
      step('Peer multiple', 'median mcap / TVL of its peers', r.multiple.toFixed(3) + '×') +
      step('Growth', '7d ' + (r.change_7d === null ? 'unreported' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + ', winsorized', '× ' + r.f_growth.toFixed(3)) +
      step('Age', r.age_days === null ? 'listed date unreported' : 'listed ' + ageText(r.age_days) + ' ago, no token', '× ' + r.f_age.toFixed(3)) +
      step('Breadth', r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's'), '× ' + r.f_breadth.toFixed(3)) +
      '<tr class="total"><td>Implied value</td><td>' + money(r.implied_value_usd) + '</td></tr>';
    $('d-multiple-src').textContent = 'Peer multiple: ' + r.multiple_source + '.';
    $('d-steps').innerHTML = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    $('d-totals').innerHTML = 'Suggested position about <b>$' + r.est_cost_usd + '</b> all in (funds plus gas) over <b>' + r.est_weeks + ' weeks</b>, cheapest chain <b>' + esc(r.cheapest_chain) + '</b>. Farm signal <b>' + r.farm_signal + '/100</b>.';
    $('detail').scrollIntoView({ behavior: 'instant', block: 'start' });
  }
  function closeDetail() {
    selected = null;
    $('detail').hidden = true;
    document.querySelectorAll('#rows tr.sel').forEach(function (tr) { tr.classList.remove('sel'); });
  }

  document.addEventListener('click', function (e) {
    var spot = e.target.closest('.spot');
    if (spot) { openDetail(spot.getAttribute('data-slug')); return; }
    var tr = e.target.closest('#rows tr');
    if (tr) { openDetail(tr.getAttribute('data-slug')); }
  });
  $('d-close').addEventListener('click', closeDetail);

  // ---- already trading
  $('live-rows').innerHTML = live.map(function (p) {
    return '<tr><td><span class="name">' + esc(p.name) + '</span> <span class="slug">' + esc(p.slug) + '</span></td>' +
      '<td>' + esc(p.category || '—') + '</td>' +
      '<td class="num">' + money(p.tvl_usd) + '</td>' +
      '<td class="num">' + money(p.mcap_usd) + '</td>' +
      '<td class="num">' + p.ratio.toFixed(2) + '×</td></tr>';
  }).join('');

  // ---- peer multiples by family
  var famNames = { markets: 'Markets', lending: 'Lending', yield: 'Yield', capital: 'Capital', assets: 'Assets', infra: 'Infrastructure', other: 'Other' };
  $('m-families').innerHTML = Object.keys(meta.family_medians).sort(function (a, b) {
    return meta.family_medians[b].n - meta.family_medians[a].n;
  }).map(function (f) {
    var m = meta.family_medians[f];
    return '<tr><td>' + (famNames[f] || f) + '</td><td>' + m.median.toFixed(3) + '× · ' + m.n + ' peers</td></tr>';
  }).join('') + '<tr><td>Global</td><td>' + meta.global_median_multiple.toFixed(3) + '× · ' + meta.peer_count + ' peers</td></tr>';

  // ---- controls wiring
  function syncFromControls() {
    state.q = $('q').value;
    state.category = $('f-category').value;
    state.chain = $('f-chain').value;
    state.watchlist = $('f-watchlist').checked;
    state.sort = $('f-sort').value;
    renderBoard();
  }
  ['q', 'f-category', 'f-chain', 'f-watchlist', 'f-sort'].forEach(function (id) {
    $(id).addEventListener(id === 'q' ? 'input' : 'change', syncFromControls);
  });
  $('reset').addEventListener('click', function () {
    state = { q: '', category: '', chain: '', watchlist: false, sort: 'value' };
    $('q').value = ''; $('f-category').value = ''; $('f-chain').value = '';
    $('f-watchlist').checked = false; $('f-sort').value = 'value';
    renderBoard();
  });

  renderBoard();
  var want = params.get('protocol');
  if (want) openDetail(want);
})();
