// Krillion — the Logbook: every answer you've ever found, diver ranks, the Krill Tank,
// the answer vault for each prompt, and the dive archive.
(function () {
  const A = window.KApp, B = window.KBank, FX = window.KFx, C = window.KRILLION_CONFIG;
  const T = B.TIERS;
  const $ = (s, el = document) => el.querySelector(s);
  const { esc, fmt } = A;

  /* ---------------- ranks ---------------- */
  const RANKS = [
    { xp: 0, name: 'Snorkeler', icon: '🤿' },
    { xp: 150, name: 'Free Diver', icon: '🫧' },
    { xp: 500, name: 'Open Water', icon: '🐠' },
    { xp: 1200, name: 'Wreck Diver', icon: '⚓' },
    { xp: 2500, name: 'Tech Diver', icon: '🔦' },
    { xp: 5000, name: 'Saturation Diver', icon: '🧪' },
    { xp: 9000, name: 'Bathyscaphe Pilot', icon: '🛸' },
    { xp: 15000, name: 'Trench Walker', icon: '🕳️' },
    { xp: 25000, name: 'Abyssal', icon: '🦑' },
    { xp: 40000, name: 'Leviathan', icon: '🐋' },
    { xp: 70000, name: 'One in a Krillion', icon: '🦐' },
  ];
  function rankOf(xp) {
    let i = 0;
    while (i + 1 < RANKS.length && xp >= RANKS[i + 1].xp) i++;
    const r = RANKS[i], next = RANKS[i + 1] || null;
    const frac = next ? (xp - r.xp) / (next.xp - r.xp) : 1;
    return Object.assign({ i, next, frac }, r);
  }

  /* ---------------- storage ---------------- */
  // S.log = { v, found: { promptId: [answerId, ...] }, xp }
  function L() {
    const S = A.S;
    if (!S.log) S.log = { v: 0, found: {}, xp: 0 };
    if (S.log.v < 1) migrate(S);
    return S.log;
  }
  function migrate(S) {
    // Seed the logbook from daily dives played before it existed.
    const log = S.log;
    for (const d of Object.keys(S.daily || {})) {
      for (const r of (S.daily[d].results || [])) if (r.key && r.pid) add(log, r.pid, r.key, true);
    }
    log.v = 1;
    A.save();
  }
  function add(log, pid, aid, silent) {
    const p = B.byId[pid]; if (!p) return null;
    const a = p.answers.find((x) => x.id === aid); if (!a) return null;
    const list = log.found[pid] || (log.found[pid] = []);
    if (list.includes(aid)) return { fresh: false, ans: a };
    list.push(aid);
    log.xp += T[a.tier].pts;
    return { fresh: true, ans: a, silent };
  }

  let last = null;
  function record(p, hit) {
    const log = L();
    const before = rankOf(log.xp);
    const res = add(log, p.id, hit.id);
    if (!res) return;
    last = { pid: p.id, id: hit.id, fresh: res.fresh, xp: res.fresh ? T[hit.tier].pts : 0 };
    if (!res.fresh) return;
    A.save();
    const after = rankOf(log.xp);
    if (after.i > before.i) setTimeout(() => rankUp(after), 900);
    if (hit.tier === 'k') {
      const n = krillCount();
      setTimeout(() => A.toast(`🦐 New krill for your tank. ${n} of ${krillTotal()} caught.`, 2800), 600);
    }
    paintStrip();
  }

  // Every guess anywhere in the game goes through KBank.match; anything that counts is logged.
  const rawMatch = B.match;
  B.match = function (p, guess) {
    const h = rawMatch(p, guess);
    if (h && !h.near) { try { record(p, h); } catch (e) { /* the logbook never blocks play */ } }
    return h;
  };

  /* ---------------- numbers ---------------- */
  const krillPrompts = () => B.prompts.filter((p) => p.krill);
  const krillTotal = () => krillPrompts().length;
  function krillCount() { const f = L().found; return krillPrompts().filter((p) => (f[p.id] || []).includes(p.krill.id)).length; }
  function totals() {
    const f = L().found;
    let found = 0, all = 0, xpAll = 0;
    for (const p of B.prompts) { all += p.answers.length; found += (f[p.id] || []).length; for (const a of p.answers) xpAll += T[a.tier].pts; }
    return { found, all, xpAll };
  }
  const pctText = (x) => (x === 0 ? '0%' : x < 0.001 ? '<0.1%' : (x * 100).toFixed(x < 0.1 ? 1 : 0) + '%');
  const foundSet = (pid) => new Set(L().found[pid] || []);

  /* ---------------- rank-up moment ---------------- */
  function rankUp(r) {
    const el = document.createElement('div');
    el.className = 'rank-pop'; el.setAttribute('role', 'status');
    el.innerHTML = `<div class="rp-rays" aria-hidden="true"></div><span class="rp-icon">${r.icon}</span><small>Rank up</small><b>${esc(r.name)}</b>${r.next ? `<span class="rp-next">Next: ${esc(r.next.name)} at ${fmt(r.next.xp)} XP</span>` : '<span class="rp-next">The top of the ocean. Or the bottom.</span>'}`;
    document.body.appendChild(el);
    FX.sfx.hit('k');
    try { FX.burst(window.innerWidth / 2, window.innerHeight * 0.38, 'k'); } catch (e) { /* no-op */ }
    A.vibrate([30, 40, 30, 40, 120]);
    el.addEventListener('click', () => el.classList.add('out'));
    setTimeout(() => el.classList.add('out'), 4200);
    setTimeout(() => el.remove(), 4900);
  }

  /* ---------------- home strip ---------------- */
  function rankBar(r, xp) {
    return `<div class="xp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(r.frac * 100)}" aria-label="Progress to next rank"><i style="width:${Math.max(2, r.frac * 100)}%"></i></div>
      <div class="xp-meta"><span class="num">${fmt(xp)} XP</span><span>${r.next ? `${fmt(r.next.xp - xp)} to ${esc(r.next.name)}` : 'Max rank'}</span></div>`;
  }
  function homePanel() {
    const log = L(), r = rankOf(log.xp), t = totals();
    return `<button class="panel logstrip" id="logStrip" aria-label="Open your logbook">
      <span class="ls-icon" aria-hidden="true">${r.icon}</span>
      <span class="ls-main"><small>Diver rank</small><b>${esc(r.name)}</b>${rankBar(r, log.xp)}</span>
      <span class="ls-side"><span><b class="num">${krillCount()}</b>/${krillTotal()}<small>krill caught</small></span><span><b class="num">${fmt(t.found)}</b><small>answers logged</small></span></span>
    </button>`;
  }
  function paintStrip() {
    const el = $('#logStrip'); if (!el) return;
    el.outerHTML = homePanel();
    bindStrip();
  }
  function bindStrip() { const el = $('#logStrip'); if (el) el.onclick = () => open(); }

  /* ---------------- the logbook ---------------- */
  function open(opts = {}) {
    const log = L(), r = rankOf(log.xp), t = totals(), f = log.found;
    const cats = {};
    for (const p of B.prompts) (cats[p.cat] = cats[p.cat] || []).push(p);
    const filter = opts.filter || 'all';
    const tiles = (ps) => ps.map((p) => {
      const got = p.krill && (f[p.id] || []).includes(p.krill.id);
      const n = (f[p.id] || []).length;
      const pct = Math.round((n / p.answers.length) * 100);
      if (filter === 'caught' && !got) return '';
      if (filter === 'missing' && got) return '';
      return `<button class="ktile ${got ? 'got' : ''}" data-vault="${esc(p.id)}" title="${esc(p.q)}">
        <span class="kt-k" aria-hidden="true">${got ? '🦐' : '<svg viewBox="0 0 48 32"><path d="M4 18c6-10 22-14 34-8 3 1.5 5 4 6 6-3-1-6-1-9 0 2 2 2 5 1 7-2-3-5-4-8-4-8 0-16 1-24-1z"/></svg>'}</span>
        <span class="kt-q">${esc(p.q.replace(/^Name (a|an|the) /i, ''))}</span>
        <span class="kt-a">${got ? esc(p.krill.display) : '???'}</span>
        <span class="kt-bar"><i style="width:${pct}%"></i></span>
        <span class="kt-n num">${n}/${p.answers.length}</span>
      </button>`;
    }).join('');
    const groups = Object.keys(cats).sort().map((c) => {
      const html = tiles(cats[c]);
      return html ? `<h4 class="kt-cat">${esc(c)}</h4><div class="ktank">${html}</div>` : '';
    }).join('');
    A.openModal('Your logbook', `
      <div class="lb-rank">
        <span class="lb-icon" aria-hidden="true">${r.icon}</span>
        <div class="lb-main"><small>Diver rank ${r.i + 1} of ${RANKS.length}</small><b>${esc(r.name)}</b>${rankBar(r, log.xp)}</div>
      </div>
      <div class="ranks-row" aria-label="All ranks">${RANKS.map((x, i) => `<span class="${i <= r.i ? 'on' : ''} ${i === r.i ? 'cur' : ''}" title="${esc(x.name)}: ${fmt(x.xp)} XP">${x.icon}</span>`).join('')}</div>
      <p class="muted lb-note">Every answer you find, in any mode, goes in the logbook once. Rarer answers are worth more XP: ${B.ORDER.map((k) => `${T[k].emoji} ${T[k].pts}`).join(' · ')}.</p>
      <div class="stats-row" style="margin:16px 0 6px">
        <div class="stat"><b>${krillCount()}<span class="faint" style="font-size:.6em">/${krillTotal()}</span></b><span>krill caught</span></div>
        <div class="stat"><b>${fmt(t.found)}</b><span>answers logged</span></div>
        <div class="stat"><b>${pctText(t.found / t.all)}</b><span>of the ocean charted</span></div>
        <div class="stat"><b>${B.prompts.filter((p) => (f[p.id] || []).length).length}</b><span>prompts explored</span></div>
      </div>
      <div class="panel-head" style="margin-top:18px"><h3 style="font-size:18px">The Krill Tank</h3>
        <div class="seg" role="tablist">${[['all', 'All'], ['caught', 'Caught'], ['missing', 'Still out there']].map(([k, l]) => `<button role="tab" aria-selected="${filter === k}" data-filter="${k}">${l}</button>`).join('')}</div></div>
      <p class="muted" style="font-size:15px;margin-top:0">One One in a Krillion answer hides in every prompt. Tap a prompt to open its vault.</p>
      ${groups || '<p class="empty">Nothing here yet. Go catch something.</p>'}
    `);
    document.querySelectorAll('#modalBody [data-vault]').forEach((b) => b.onclick = () => vault(b.dataset.vault, { back: () => open({ filter }) }));
    document.querySelectorAll('#modalBody [data-filter]').forEach((b) => b.onclick = () => open({ filter: b.dataset.filter }));
  }

  /* ---------------- answer vault ---------------- */
  function vault(pid, opts = {}) {
    const p = B.byId[pid]; if (!p) return;
    const got = foundSet(pid);
    const reveal = !!opts.reveal;
    const n = p.answers.filter((a) => got.has(a.id)).length;
    const xpGot = p.answers.filter((a) => got.has(a.id)).reduce((s, a) => s + T[a.tier].pts, 0);
    const xpAll = p.answers.reduce((s, a) => s + T[a.tier].pts, 0);
    const order = B.ORDER.slice().reverse();
    const sections = order.map((k) => {
      const list = p.byTier[k];
      if (!list.length) return '';
      const mine = list.filter((a) => got.has(a.id));
      const hidden = list.length - mine.length;
      const shown = reveal ? list : mine;
      return `<div class="vault-tier tc-${k}">
        <h4><span>${T[k].emoji}</span>${esc(T[k].name)} <span class="faint num">${mine.length}/${list.length}</span></h4>
        <div class="chips">${shown.map((a) => `<span class="chip tc-${k} ${got.has(a.id) ? 'mine' : 'ghost'} ${a.id === opts.hl ? 'hl' : ''}">${got.has(a.id) ? '<i>✓</i>' : ''}${esc(a.display)}</span>`).join('')}
        ${!reveal && hidden ? `<span class="chip locked-chip">+${hidden} hidden</span>` : ''}</div>
      </div>`;
    }).join('');
    A.openModal(p.q, `
      <p class="muted" style="margin-top:0">${esc(p.cat)}. You’ve logged <b>${n}</b> of ${p.answers.length} answers, ${fmt(xpGot)} of ${fmt(xpAll)} XP.</p>
      <div class="xp-bar" style="margin:4px 0 18px"><i style="width:${Math.max(1, (n / p.answers.length) * 100)}%"></i></div>
      ${sections}
      <div class="reveal-actions">
        ${opts.back ? '<button class="btn ghost small" id="vBack">Back</button>' : ''}
        <button class="btn ${reveal ? 'ghost' : ''} small" id="vReveal">${reveal ? 'Hide the ones I haven’t found' : 'Reveal every answer'}</button>
      </div>
      ${reveal ? '' : '<p class="faint" style="font-size:14px">Revealing spoils the prompt for next time. The vault stays the same either way.</p>'}`);
    const bk = $('#vBack'); if (bk) bk.onclick = opts.back;
    $('#vReveal').onclick = () => vault(pid, Object.assign({}, opts, { reveal: !reveal }));
  }

  /* ---------------- dive archive ---------------- */
  function archive() {
    const S = A.S, t = A.today();
    const days = [];
    for (let d = A.addDays(t, -1); d >= C.launchDay; d = A.addDays(d, -1)) days.push(d);
    const played = days.filter((d) => S.daily[d] && S.daily[d].status === 'done').length;
    A.openModal('Dive archive', `
      <p class="muted" style="margin-top:0">Every daily dive since #1. Catch up on the ones you missed. Archive dives fill your logbook and history but don’t count toward your streak or the leaderboard.</p>
      <p class="faint num" style="font-size:14px">${played} of ${days.length} past dives done</p>
      <ul class="past archive">${days.map((d) => {
        const r = S.daily[d];
        const done = r && r.status === 'done';
        const mid = r && r.status === 'playing';
        return `<li><button data-arch="${d}" class="${done ? 'done' : ''}">
          <span>#${A.diveNo(d)} <span class="faint">${A.niceDate(d)}</span>${r && r.archive ? ' <span class="arch-tag">archive</span>' : ''}</span>
          ${done ? `<span class="e">${r.results.map(A.emojiOf).join('')}</span><b class="num">${fmt(A.depthOf(r.score))} m</b>`
            : `<b class="go">${mid ? `Resume ${r.results.length + 1}/7` : 'Dive it'}</b>`}
        </button></li>`;
      }).join('')}</ul>`);
    document.querySelectorAll('#modalBody [data-arch]').forEach((b) => b.onclick = () => {
      const d = b.dataset.arch;
      A.closeModal();
      if (S.daily[d] && S.daily[d].status === 'done') A.summary(d); else A.startDaily(d);
    });
  }

  window.KLog = {
    get last() { return last; }, clearLast() { last = null; },
    open, vault, archive, homePanel, bindStrip, rankOf, krillCount, krillTotal, foundSet, RANKS,
  };
  L();
})();
