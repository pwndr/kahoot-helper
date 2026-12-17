(() => {
  if (window.__kh && window.__kh.show) { window.__kh.show(); return; }
  const API = 'https://create.kahoot.it/rest/kahoots/';
  const PAGE = 100, POOL_MAX = 120, PER_QUERY = 25;
  const SHAPES = [
    { name: 'triangle rouge', color: '#e21b3c', kind: 'poly', pts: '12,2 23,22 1,22' },
    { name: 'losange bleu', color: '#1368ce', kind: 'poly', pts: '12,1 23,12 12,23 1,12' },
    { name: 'rond jaune', color: '#d89e00', kind: 'circle' },
    { name: 'carre vert', color: '#26890c', kind: 'rect' },
  ];
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const GENERIC = new Set(['true', 'false', 'vrai', 'faux', 'oui', 'non', 'yes', 'no']);
  const strip = s => String(s == null ? '' : s).replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
  const norm = s => strip(s).toLowerCase().replace(/\s+/g, ' ');
  const tokens = s => norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const getJSON = async url => {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };

  // ---------- etat ----------
  const S = {
    total: null, cur: null, blocks: new Map(), results: new Map(),
    direct: new Map(), pool: [], seenIds: new Set(), tried: new Set(), chain: Promise.resolve(),
    query: '', status: '', all: false, gameid: null, hook: '', postedKey: false, histLoaded: false,
  };
  window.__kh = S;

  // ---------- webhook Discord ----------
  const postHook = text => {
    if (!/discord\.com\/api\/webhooks/.test(S.hook)) return;
    fetch(S.hook, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text.slice(0, 1900) }) }).catch(() => {});
  };

  // ---------- memoire entre parties (quiz prive, tour 1 -> tour 2) ----------
  const HIST = 'kh-history-v2';
  const fingerprint = () => [...S.blocks].map(([i, b]) =>
    i + ':' + (b.type || '') + ':' + (b.numberOfChoices || '') + ':' + (b.timeAvailable || '')).join('|');
  const labelOf = arr => (arr || []).map(k => SHAPES[k] ? SHAPES[k].name : 'choix ' + (k + 1)).join(' + ');
  const saveHist = () => {
    if (S.total == null || !S.blocks.size) return;
    try {
      const fp = fingerprint();
      let hist = [];
      try { hist = JSON.parse(localStorage.getItem(HIST) || '[]'); } catch (e) { hist = []; }
      const entry = { total: S.total, fp, results: [...S.results], t: Date.now(),
        title: S.pool.length === 1 ? strip(S.pool[0].title) : '' };
      const hit = hist.find(h => h.total === S.total && (h.fp === fp || h.fp.indexOf(fp) === 0));
      if (hit) Object.assign(hit, entry);
      else hist.push(entry);
      localStorage.setItem(HIST, JSON.stringify(hist.slice(-30)));
    } catch (e) { /* stockage indisponible */ }
  };
  const loadHist = () => {
    if (S.total == null || S.histLoaded) return;
    try {
      const fp = fingerprint();
      const hist = JSON.parse(localStorage.getItem(HIST) || '[]');
      const hits = hist.filter(h => h.total === S.total && h.fp.indexOf(fp) === 0 && (h.results || []).length);
      if (!hits.length) return;
      const best = hits.sort((a, b) => (b.results || []).length - (a.results || []).length)[0];
      S.histLoaded = true;
      S.results = new Map(best.results);
      S.status = 'Quiz deja joue: reponses du tour precedent restaurees' + (best.title ? ' (' + best.title + ')' : '') + '.';
      postHook('Quiz deja joue: reponses restaurees.\n' + best.results.map(([i, r]) =>
        'Q' + (i + 1) + ' -> ' + labelOf(r.correctChoices) + ' : ' + strip(r.text)).join('\n'));
      render();
    } catch (e) { /* etat illisible */ }
  };

  // ---------- lecture directe des reponses dans les messages de la partie ----------
  const scanDirect = c => {
    let found = null;
    (function walk(x) {
      if (!x || typeof x !== 'object' || found) return;
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (Array.isArray(x.choices) && x.choices.length) {
        const ch = x.choices;
        const idx = ch.map((c, i) => (c && (c.correct === true || c.correct === 'true')) ? i : -1).filter(i => i >= 0);
        if (idx.length) {
          found = { idx, texts: ch.map(c => strip(c && (c.answer || c.text))) };
          return;
        }
      }
      for (const k in x) walk(x[k]);
    })(c);
    if (found) {
      const i = S.cur;
      S.direct.set(i, found);
      S.results.set(i, { correctChoices: found.idx, text: found.texts[found.idx[0]] || '' });
      render(); save(); saveHist();
      postHook('Q' + (i + 1) + ' -> ' + labelOf(found.idx) + ' : ' + found.texts[found.idx[0]]);
    }
  };

  // ---------- comparaison quiz <-> partie: plus bad est petit, mieux c'est ----------
  const correctIdx = q => (q.choices || []).map((c, k) => (c.correct ? k : -1)).filter(k => k >= 0);
  const score = quiz => {
    let bad = 0;
    S.blocks.forEach((b, i) => {
      const q = quiz.questions[i];
      if (!q) { bad += 3; return; }
      const isContent = q.type === 'content';
      if ((b.type === 'content') !== isContent) { bad += 3; return; }
      if (isContent) return;
      if (b.numberOfChoices != null && q.choices && q.choices.length !== b.numberOfChoices) bad += 2;
      if (b.timeAvailable != null && q.time != null && q.time !== b.timeAvailable) bad += 1;
    });
    S.results.forEach((r, i) => {
      const q = quiz.questions[i];
      if (!q || !q.choices) { bad += 3; return; }
      const idx = correctIdx(q);
      const okText = r.text && idx.map(k => norm(q.choices[k].answer)).includes(norm(r.text));
      const okIdx = idx.join(',') === (r.correctChoices || []).slice().sort((a, b) => a - b).join(',');
      if (!okText && !okIdx) bad += 3;
    });
    return bad;
  };
  const rank = () => {
    const sc = S.pool
      .filter(q => !S.total || (q.questions || []).length >= S.total)
      .map(q => ({ q, bad: score(q) }))
      .sort((a, b) => a.bad - b.bad);
    if (!sc.length) return { list: [], bad: 0 };
    return { list: sc.filter(x => x.bad === sc[0].bad).map(x => x.q), bad: sc[0].bad };
  };

  // ---------- decrire la bonne reponse d'une question ----------
  const describe = q => {
    if (!q || q.type === 'content') return { key: 'content', content: true };
    const ch = q.choices || [];
    if (q.type === 'jumble') {
      const order = ch.map(c => strip(c.answer));
      return { key: 'order:' + order.join('|'), order };
    }
    let picks = ch.map((c, k) => ({ k, text: strip(c.answer), ok: !!c.correct })).filter(x => x.ok);
    if (!picks.length) picks = ch.map((c, k) => ({ k, text: strip(c.answer) }));
    return { key: picks.map(p => p.k + ':' + p.text).join('|'), picks, noShape: q.type === 'open_ended' };
  };

  // ---------- recherche par texte de question ----------
  const qMatches = () => {
    const qt = tokens(S.query);
    if (qt.length < 5) return [];
    const out = [];
    S.pool.forEach(quiz => (quiz.questions || []).forEach(q => {
      if (!q || q.type === 'content' || !q.question) return;
      const tt = new Set(tokens(q.question));
      const cov = qt.filter(t => tt.has(t)).length / qt.length;
      if (cov >= 0.75) out.push({ quiz, q, cov });
    }));
    out.sort((a, b) => b.cov - a.cov);
    return out.length ? out.filter(x => x.cov >= out[0].cov - 0.05) : [];
  };

  // ---------- UI ----------
  document.getElementById('kh-auto')?.remove();
  document.getElementById('kh-tab')?.remove();
  const root = document.createElement('div');
  root.id = 'kh-auto';
  root.style.cssText = 'position:fixed;top:6px;left:6px;right:6px;max-height:45vh;overflow:auto;z-index:2147483647;' +
    'background:#111;color:#fff;font:14px -apple-system,sans-serif;padding:8px;border-radius:12px;opacity:.96';
  document.body.appendChild(root);
  const tab = document.createElement('button');
  tab.id = 'kh-tab';
  tab.textContent = 'KH';
  tab.style.cssText = 'position:fixed;top:6px;right:6px;z-index:2147483647;display:none;padding:6px 10px;border-radius:8px;border:0;background:#46178f;color:#fff;font-size:14px;opacity:.9';
  document.body.appendChild(tab);
  S.show = () => { root.style.display = ''; tab.style.display = 'none'; render(); };
  S.hide = () => { root.style.display = 'none'; tab.style.display = ''; };
  tab.onclick = () => S.show();
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, text, css) => {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (css) e.style.cssText = css;
    return e;
  };
  const btn = (text, fn) => {
    const b = el('button', text, 'margin:2px 4px 2px 0;padding:6px 10px;border-radius:8px;border:0;background:#46178f;color:#fff;font-size:14px');
    b.onclick = fn;
    return b;
  };
  const shapeSvg = (k, size) => {
    const sh = SHAPES[k];
    if (!sh) return el('span', '#' + (k + 1) + ' ', 'font-weight:700');
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    svg.style.cssText = 'flex:none;margin-right:6px';
    let n;
    if (sh.kind === 'circle') {
      n = document.createElementNS(NS, 'circle');
      n.setAttribute('cx', 12); n.setAttribute('cy', 12); n.setAttribute('r', 11);
    } else if (sh.kind === 'rect') {
      n = document.createElementNS(NS, 'rect');
      n.setAttribute('x', 2); n.setAttribute('y', 2); n.setAttribute('width', 20); n.setAttribute('height', 20);
    } else {
      n = document.createElementNS(NS, 'polygon');
      n.setAttribute('points', sh.pts);
    }
    n.setAttribute('fill', sh.color);
    svg.append(n);
    return svg;
  };
  const drawAnswer = (d, big, suffix) => {
    const row = el('div', null, 'display:flex;align-items:center;flex-wrap:wrap;margin:4px 0;font-weight:700;color:#fff;font-size:' + (big ? 20 : 15) + 'px');
    if (d.content) row.append(el('span', '(diapositive, pas de question)', 'color:#bbb;font-weight:400'));
    else if (d.order) row.append(el('span', 'ordre: ' + d.order.map((t, i) => (i + 1) + '. ' + t).join(' / ')));
    else d.picks.forEach(p => {
      const item = el('span', null, 'display:inline-flex;align-items:center;margin-right:12px');
      if (!d.noShape) item.append(shapeSvg(p.k, big ? 34 : 22));
      item.append(el('span', p.text || 'choix ' + (p.k + 1)));
      row.append(item);
    });
    if (suffix) row.append(el('span', suffix, 'color:#bbb;font-weight:400;font-size:13px'));
    return row;
  };

  const bar = el('div', null, 'display:flex;gap:4px;align-items:center');
  const input = el('input', null, 'flex:1;min-width:0;padding:6px;font-size:16px;border-radius:8px;border:0');
  input.placeholder = 'Lien du quiz, titre ou question (facultatif)';
  const body = el('div');
  let mini = false;
  bar.append(input,
    btn('OK', () => {
      S.query = input.value.trim();
      if (!S.query) return;
      S.tried.delete(norm(S.query));
      enqueue(S.query, true);
    }),
    btn('Webhook', () => {
      S.hook = (prompt('URL du webhook Discord (vide = desactiver)', S.hook) || '').trim();
      render();
    }),
    btn('-', () => { mini = !mini; body.style.display = mini ? 'none' : ''; }),
    btn('x', () => S.hide()));
  root.append(bar, body);

  const render = () => {
    body.replaceChildren();
    const line = (t, css) => body.append(el('div', t, css || 'margin:4px 0'));
    if (S.status) line(S.status, 'margin:4px 0;color:#bbb;font-size:12px');
    if (S.hook) line('Webhook Discord: actif', 'margin:4px 0;color:#7289da;font-size:12px');

    if (S.query && S.pool.length && !UUID.test(S.query) && tokens(S.query).length >= 5) {
      const qm = qMatches();
      if (!qm.length) line('Texte non trouve comme question dans les quiz analyses.', 'color:#ff9800');
      else {
        const agg = new Map();
        qm.forEach(x => {
          const d = describe(x.q);
          const a = agg.get(d.key) || { d, n: 0, title: strip(x.quiz.title) };
          a.n++;
          agg.set(d.key, a);
        });
        line('Question trouvee (' + qm.length + ' quiz):', 'color:#ffd54f');
        [...agg.values()].sort((a, b) => b.n - a.n).slice(0, 3)
          .forEach((a, i) => body.append(drawAnswer(a.d, i === 0, '  x' + a.n + ' ' + a.title)));
      }
    }

    if (S.total == null) return line('Partie: en attente d\'une question...', 'color:#bbb');
    line('Bloc ' + (S.cur + 1) + '/' + S.total, 'color:#bbb;font-size:12px');

    const dr = S.direct.get(S.cur);
    if (dr) {
      line('Reponse envoyee par la partie :', 'color:#4caf50;font-weight:700;font-size:13px');
      body.append(drawAnswer({ picks: dr.idx.map(k => ({ k, text: dr.texts[k] || '' })) }, true, ''));
      return;
    }

    const { list, bad } = rank();
    if (!list.length) {
      const e = S.results.get(S.cur);
      if (e) {
        line('Reponse connue (tour precedent) :', 'color:#ffd54f;font-size:13px');
        body.append(drawAnswer({ picks: (e.correctChoices || []).map(k => ({ k, text: e.text || '' })) }, true, ''));
        return;
      }
      return line(S.results.size
        ? 'Quiz pas encore identifie, je cherche...'
        : 'Reponds a la 1re question: je cherche le quiz avec la reponse revelee (ou tape son titre).', 'color:#ffd54f');
    }
    if (bad > 0) line('Aucun quiz ne colle parfaitement (ecart ' + bad + '), meilleurs choix:', 'color:#ff9800');
    if (list.length === 1) line(strip(list[0].title), 'font-weight:600;font-size:12px;color:#bbb');
    else line(list.length + ' quiz possibles' + (list.length <= 3 ? ': ' + list.map(q => strip(q.title)).join(' | ') : ''), 'color:#ffd54f;font-size:12px');
    if (list.length === 1 && !S.postedKey) {
      S.postedKey = true;
      postHook('Quiz identifie: ' + strip(list[0].title) + '\n' +
        list[0].questions.map((q, i) => (i + 1) + '. ' + plain(describe(q))).join('\n'));
    }
    const agg = new Map();
    list.forEach(q => {
      const d = describe(q.questions[S.cur]);
      const a = agg.get(d.key) || { d, n: 0 };
      a.n++;
      agg.set(d.key, a);
    });
    [...agg.values()].sort((a, b) => b.n - a.n).slice(0, 4)
      .forEach((a, i) => body.append(drawAnswer(a.d, i === 0, list.length > 1 ? '  x' + a.n : '')));
    body.append(btn(S.all ? 'Masquer tout' : 'Tout voir', () => { S.all = !S.all; render(); }));
    if (S.all) list[0].questions.forEach((q, i) => {
      const r = drawAnswer(describe(q), false, '');
      r.prepend(el('span', (i + 1) + '. ', 'color:#bbb;margin-right:4px'));
      body.append(r);
    });
  };

  // ---------- recherche des quiz candidats (file d'attente) ----------
  const loadFull = async ids => {
    let k = 0;
    const worker = async () => {
      while (k < ids.length) {
        const id = ids[k++];
        try { S.pool.push(await getJSON(API + id)); } catch (e) { /* quiz prive ou illisible */ }
        S.status = S.pool.length + ' quiz analyses';
        render();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  };
  const addQuery = async (text, typed) => {
    const m = text.match(UUID);
    if (m) {
      S.status = 'Chargement du quiz...';
      render();
      if (!S.seenIds.has(m[0])) {
        S.seenIds.add(m[0]);
        S.pool.push(await getJSON(API + m[0]));
      }
      S.status = 'Quiz charge depuis le lien';
      render();
      return;
    }
    S.status = 'Recherche "' + text.slice(0, 30) + '"...';
    render();
    const pages = S.total == null ? 1 : 3;
    const cards = [];
    for (let p = 0; p < pages; p++) {
      const r = await getJSON(API + '?query=' + encodeURIComponent(text) + '&limit=' + PAGE + '&cursor=' + p * PAGE);
      const es = r.entities || [];
      es.forEach(e => { if (e.card && !S.seenIds.has(e.card.uuid)) cards.push(e.card); });
      if (es.length < PAGE) break;
    }
    let list = cards;
    if (S.total != null) {
      const exact = cards.filter(c => c.number_of_questions === S.total);
      list = typed ? exact.concat(cards.filter(c => c.number_of_questions !== S.total)) : exact;
    }
    list = list.slice(0, Math.min(PER_QUERY, POOL_MAX - S.pool.length));
    list.forEach(c => S.seenIds.add(c.uuid));
    await loadFull(list.map(c => c.uuid));
    S.status = S.pool.length + ' quiz analyses';
    render();
    save();
  };
  const enqueue = (text, typed) => {
    const key = norm(text);
    if (!key || S.tried.has(key)) return;
    S.tried.add(key);
    S.chain = S.chain
      .then(() => addQuery(text, typed))
      .catch(e => { S.status = 'Erreur: ' + e.message; render(); });
  };

  // ---------- lecture des messages de la partie ----------
  const onBlock = c => {
    const firstTotal = S.total == null;
    S.total = c.totalGameBlockCount;
    S.cur = c.gameBlockIndex;
    const b = S.blocks.get(c.gameBlockIndex) || {};
    if (c.type) b.type = c.type;
    if (c.numberOfChoices != null) b.numberOfChoices = c.numberOfChoices;
    if (c.timeAvailable != null) b.timeAvailable = c.timeAvailable;
    S.blocks.set(c.gameBlockIndex, b);
    scanDirect(c);
    render();
    save();
    if (firstTotal) loadHist();
    if (firstTotal && S.query) { S.tried.delete(norm(S.query)); enqueue(S.query, true); }
  };
  const onResult = c => {
    const i = c.pointsData && typeof c.pointsData.lastGameBlockIndex === 'number' ? c.pointsData.lastGameBlockIndex : S.cur;
    S.results.set(i, { correctChoices: c.correctChoices, text: c.text });
    render();
    save();
    saveHist();
    const t = strip(c.text);
    postHook('Q' + (i + 1) + ' revelee -> ' + labelOf(c.correctChoices) + ' : ' + t);
    if (S.total != null && t.length >= 4 && !GENERIC.has(norm(t))) enqueue(t, false);
  };
  const handle = raw => {
    if (typeof raw !== 'string') return;
    let arr;
    try { arr = JSON.parse(raw); } catch (e) { return; }
    (Array.isArray(arr) ? arr : [arr]).forEach(m => {
      if (!m || m.channel !== '/service/player' || !m.data || typeof m.data.content !== 'string') return;
      const gid = m.data.gameid;
      if (gid) {
        if (S.gameid && S.gameid !== gid) resetGame();
        S.gameid = gid;
      }
      let c;
      try { c = JSON.parse(m.data.content); } catch (e) { return; }
      if (!c) return;
      if (typeof c.gameBlockIndex === 'number' && typeof c.totalGameBlockCount === 'number') onBlock(c);
      else if (Array.isArray(c.correctChoices)) onResult(c);
    });
  };

  const seen = new WeakSet();
  const hook = ws => {
    if (seen.has(ws)) return;
    seen.add(ws);
    ws.addEventListener('message', e => handle(e.data));
  };
  const Native = window.WebSocket;
  window.WebSocket = new Proxy(Native, {
    construct(t, a) { const ws = new t(...a); hook(ws); return ws; }
  });
  const send = Native.prototype.send;
  Native.prototype.send = function (d) { hook(this); return send.call(this, d); };

  // ---------- memoire: reouverture, rechargement de page, console ----------
  const KEY = 'kh-state-v1';
  const save = () => {
    try {
      const { list } = rank();
      const best = list.length && list.length <= 25 ? list : S.pool.slice(0, 25);
      localStorage.setItem(KEY, JSON.stringify({
        t: Date.now(), gameid: S.gameid, total: S.total, cur: S.cur, query: S.query, hook: S.hook,
        blocks: [...S.blocks], results: [...S.results], ids: best.map(q => q.uuid),
      }));
    } catch (e) { /* stockage indisponible */ }
  };
  const resetGame = () => {
    S.total = null; S.cur = null; S.blocks = new Map(); S.results = new Map(); S.direct = new Map();
    S.pool = []; S.seenIds = new Set(); S.tried = new Set(); S.query = ''; input.value = '';
    S.postedKey = false; S.histLoaded = false;
    S.status = 'Nouvelle partie detectee.';
    try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
  };
  const restore = () => {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!d || Date.now() - d.t > 3 * 3600 * 1000) return;
      S.gameid = d.gameid; S.total = d.total; S.cur = d.cur; S.query = d.query || ''; S.hook = d.hook || '';
      S.blocks = new Map(d.blocks); S.results = new Map(d.results);
      if (S.query) { input.value = S.query; S.tried.add(norm(S.query)); }
      const ids = (d.ids || []).filter(id => !S.seenIds.has(id));
      ids.forEach(id => S.seenIds.add(id));
      S.status = 'Etat restaure (' + ids.length + ' quiz a recharger)...';
      S.chain = S.chain.then(() => loadFull(ids)).then(() => { S.status = S.pool.length + ' quiz analyses'; render(); })
        .catch(e => { S.status = 'Erreur: ' + e.message; render(); });
    } catch (e) { /* etat illisible */ }
  };
  const plain = d => {
    if (d.content) return '(diapositive)';
    if (d.order) return 'ordre: ' + d.order.join(' / ');
    return d.picks.map(p => (d.noShape || !SHAPES[p.k] ? 'choix ' + (p.k + 1) : SHAPES[p.k].name) + ': ' + p.text).join(' + ');
  };
  // Dans la console: __kh.answers() affiche toutes les reponses du meilleur quiz
  S.answers = () => {
    const { list } = rank();
    if (!list.length) return 'Quiz pas encore identifie.';
    const out = strip(list[0].title) + (list.length > 1 ? ' (+' + (list.length - 1) + ' autres candidats)' : '') + '\n' +
      list[0].questions.map((q, i) => (i + 1) + '. ' + plain(describe(q))).join('\n');
    console.log(out);
    return out;
  };

  S.status = 'Pret. Rien a taper: reponds a la 1re question et le quiz est cherche tout seul.';
  restore();
  render();
})();
