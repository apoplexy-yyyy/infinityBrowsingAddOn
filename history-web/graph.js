(() => {
  const EXT = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id;
  const COL = 340; // 列の間隔(カード幅 240 + 線)
  const ROW = 210; // 行の間隔(サムネイル 150 + タイトル)
  const CARD_W = 240;
  const THUMB_H = 150;
  const MIN_SCALE = 0.08;
  const MAX_SCALE = 2.5;

  const viewport = document.getElementById('viewport');
  const world = document.getElementById('world');
  const edgesSvg = document.getElementById('edges');
  const cardsEl = document.getElementById('cards');
  const emptyEl = document.getElementById('empty');
  const countEl = document.getElementById('count');

  let nodes = {};
  let tabCurrent = {};
  let thumbs = new Map();
  let pos = {};
  let bounds = { x: 0, y: 0, w: 0, h: 0 };
  const cardEls = new Map();
  const view = { x: 40, y: 80, s: 1 };
  let flying = false;

  const hostOf = (url) => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch (_) {
      return url;
    }
  };
  const faviconUrl = (url) => (EXT ? chrome.runtime.getURL('/_favicon/') + '?pageUrl=' + encodeURIComponent(url) + '&size=32' : '');
  const hue = (s) => {
    let h = 0;
    for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360;
    return h;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // 背景タブなどで描画が止まっていても先へ進めるよう、時間でも抜ける
  const nextFrame = () => new Promise((r) => {
    requestAnimationFrame(() => requestAnimationFrame(r));
    setTimeout(r, 50);
  });

  // ---- データ ----

  async function loadData() {
    if (!EXT) return loadDemo();
    const [{ nodes: n = {} }, { tabCurrent: tc = {} }] = await Promise.all([
      chrome.storage.local.get('nodes'),
      chrome.storage.session.get('tabCurrent'),
    ]);
    nodes = n;
    tabCurrent = tc;
    thumbs = await ThumbDB.getAll().catch(() => new Map());
  }

  // 拡張として開いていないとき(ファイルを直接開いたとき)の見本
  function loadDemo() {
    const pages = [
      ['ニュース トップ', 'https://news.example.com/'],
      ['新しい観測衛星が打ち上げ', 'https://news.example.com/space/1'],
      ['衛星の仕組みを図解', 'https://science.example.org/satellite'],
      ['軌道の種類', 'https://science.example.org/orbit'],
      ['打ち上げ動画', 'https://video.example.net/watch/42'],
      ['今日の天気', 'https://news.example.com/weather'],
      ['週間予報', 'https://weather.example.jp/week'],
      ['レシピを探す', 'https://recipes.example.com/'],
      ['かぼちゃのスープ', 'https://recipes.example.com/pumpkin-soup'],
      ['ブレンダーの選び方', 'https://shop.example.com/guide/blender'],
      ['材料の買い物リスト', 'https://recipes.example.com/pumpkin-soup/list'],
    ];
    const parents = [null, 0, 1, 2, 1, 0, 5, null, 7, 8, 8];
    const t0 = Date.now() - 3600e3;
    nodes = {};
    thumbs = new Map();
    pages.forEach(([title, url], i) => {
      const id = 'd' + i;
      nodes[id] = { id, title, url, parentId: parents[i] == null ? null : 'd' + parents[i], tabId: 1, time: t0 + i * 60e3 };
      thumbs.set(id, demoThumb(title, url));
    });
    tabCurrent = { 1: 'd10', 2: 'd4' };
  }

  function demoThumb(title, url) {
    const h = hue(hostOf(url));
    const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="250">
      <rect width="400" height="250" fill="#fff"/>
      <rect width="400" height="44" fill="hsl(${h},55%,45%)"/>
      <text x="16" y="29" font-family="sans-serif" font-size="16" fill="#fff">${esc(hostOf(url))}</text>
      <text x="16" y="82" font-family="sans-serif" font-size="20" font-weight="bold" fill="#222">${esc(title)}</text>
      <rect x="16" y="100" width="230" height="120" rx="6" fill="hsl(${h},40%,88%)"/>
      ${[0, 1, 2, 3, 4, 5].map((i) => `<rect x="262" y="${104 + i * 18}" width="${110 - (i % 3) * 18}" height="8" rx="4" fill="#ddd"/>`).join('')}
    </svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  // ---- レイアウト: ルートを時系列で上から、深くなるほど右へ ----

  function layout() {
    const list = Object.values(nodes).sort((a, b) => a.time - b.time);
    const kids = {};
    const roots = [];
    for (const n of list) {
      if (n.parentId && nodes[n.parentId]) (kids[n.parentId] = kids[n.parentId] || []).push(n.id);
      else roots.push(n.id);
    }
    pos = {};
    let row = 0;
    // 深い履歴でも溢れないよう、再帰ではなくスタックで並べる
    for (const r of roots) {
      const stack = [{ id: r, depth: 0, done: false }];
      while (stack.length) {
        const item = stack.pop();
        const ch = kids[item.id] || [];
        if (!ch.length) {
          pos[item.id] = { x: item.depth * COL, y: row * ROW };
          row++;
        } else if (!item.done) {
          item.done = true;
          stack.push(item);
          for (let i = ch.length - 1; i >= 0; i--) stack.push({ id: ch[i], depth: item.depth + 1, done: false });
        } else {
          const a = pos[ch[0]].y;
          const b = pos[ch[ch.length - 1]].y;
          pos[item.id] = { x: item.depth * COL, y: (a + b) / 2 };
        }
      }
      row += 0.3; // 木と木の間を少し空ける
    }
    let maxX = 0;
    let maxY = 0;
    for (const p of Object.values(pos)) {
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    bounds = { x: 0, y: 0, w: maxX + CARD_W, h: maxY + ROW };
  }

  // ---- 描画 ----

  function liveSet() {
    return new Set(Object.values(tabCurrent));
  }

  function recentId() {
    let best = null;
    for (const n of Object.values(nodes)) if (!best || n.time > best.time) best = n;
    return best && best.id;
  }

  function fillThumb(box, node) {
    box.textContent = '';
    const src = thumbs.get(node.id);
    if (src) {
      const img = document.createElement('img');
      img.className = 'shot';
      img.src = src;
      img.alt = '';
      img.draggable = false;
      box.appendChild(img);
      return;
    }
    const ph = document.createElement('div');
    ph.className = 'placeholder';
    const host = hostOf(node.url);
    if (EXT) {
      const icon = document.createElement('img');
      icon.src = faviconUrl(node.url);
      icon.alt = '';
      ph.appendChild(icon);
    } else {
      const letter = document.createElement('div');
      letter.className = 'letter';
      letter.style.background = `hsl(${hue(host)},55%,45%)`;
      letter.textContent = (host[0] || '?').toUpperCase();
      ph.appendChild(letter);
    }
    const t = document.createElement('div');
    t.textContent = host;
    ph.appendChild(t);
    box.appendChild(ph);
  }

  function makeCard(node) {
    const el = document.createElement('div');
    el.className = 'card';
    el.dataset.id = node.id;
    el.innerHTML = '<div class="thumb"></div><div class="meta"><img alt=""><div class="text"><div class="title"></div><div class="host"></div></div></div>';
    return el;
  }

  function render() {
    layout();
    const live = liveSet();
    const recent = recentId();
    const ids = Object.keys(nodes);
    emptyEl.hidden = ids.length > 0;
    countEl.textContent = ids.length ? `${ids.length} ページ` : '';

    for (const [id, el] of cardEls) {
      if (!nodes[id]) {
        el.remove();
        cardEls.delete(id);
      }
    }
    for (const id of ids) {
      const node = nodes[id];
      let el = cardEls.get(id);
      if (!el) {
        el = makeCard(node);
        cardEls.set(id, el);
        cardsEl.appendChild(el);
      }
      const p = pos[id];
      el.style.transform = `translate(${p.x}px, ${p.y}px)`;
      el.classList.toggle('live', live.has(id));
      el.classList.toggle('recent', id === recent && !live.has(id));
      el.title = `${node.title || node.url}\n${node.url}`;
      const thumbKey = (thumbs.get(id) || '').length + ':' + node.url;
      if (el.dataset.thumbKey !== thumbKey) {
        fillThumb(el.querySelector('.thumb'), node);
        el.dataset.thumbKey = thumbKey;
      }
      el.querySelector('.title').textContent = node.title || hostOf(node.url);
      el.querySelector('.host').textContent = hostOf(node.url);
      const icon = el.querySelector('.meta img');
      if (icon && EXT) icon.src = faviconUrl(node.url);
      else if (icon) icon.remove();
      let dot = el.querySelector('.live-dot');
      if (live.has(id) && !dot) {
        dot = document.createElement('div');
        dot.className = 'live-dot';
        dot.textContent = '表示中';
        el.querySelector('.thumb').appendChild(dot);
      } else if (!live.has(id) && dot) {
        dot.remove();
      }
    }

    const paths = [];
    for (const id of ids) {
      const n = nodes[id];
      if (!n.parentId || !pos[n.parentId]) continue;
      const a = pos[n.parentId];
      const b = pos[id];
      const x1 = a.x + CARD_W;
      const y1 = a.y + THUMB_H / 2;
      const x2 = b.x;
      const y2 = b.y + THUMB_H / 2;
      const mx = (x1 + x2) / 2;
      const cls = live.has(id) ? ' class="live"' : '';
      paths.push(`<path${cls} d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}"/>`);
    }
    edgesSvg.setAttribute('width', bounds.w);
    edgesSvg.setAttribute('height', bounds.h);
    edgesSvg.innerHTML = paths.join('');
  }

  // ---- 表示位置 ----

  function applyView() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
    viewport.style.backgroundPosition = `${view.x}px ${view.y}px`;
    viewport.style.backgroundSize = `${24 * view.s}px ${24 * view.s}px`;
    try {
      sessionStorage.setItem('view', JSON.stringify(view));
    } catch (_) {}
  }

  function centerOn(id, scale) {
    const p = pos[id];
    if (!p) return;
    if (scale) view.s = scale;
    view.x = innerWidth / 2 - (p.x + CARD_W / 2) * view.s;
    view.y = innerHeight / 2 - (p.y + THUMB_H / 2) * view.s;
    applyView();
  }

  function fitAll() {
    if (!bounds.w) return;
    const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.min((innerWidth - 80) / bounds.w, (innerHeight - 140) / bounds.h, 1.2)));
    view.s = s;
    view.x = (innerWidth - bounds.w * s) / 2;
    view.y = 70 + (innerHeight - 110 - bounds.h * s) / 2;
    applyView();
  }

  function cardScreenRect(id) {
    const p = pos[id];
    return {
      x: view.x + p.x * view.s,
      y: view.y + p.y * view.s,
      w: CARD_W * view.s,
      h: THUMB_H * view.s,
    };
  }

  // ---- パンとズーム ----

  let drag = null;
  viewport.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || flying) return;
    drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false, card: e.target.closest('.card') };
    viewport.setPointerCapture(e.pointerId);
  });
  viewport.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    viewport.classList.add('dragging');
    view.x = drag.vx + dx;
    view.y = drag.vy + dy;
    applyView();
  });
  const endDrag = (e, cancelled) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    viewport.classList.remove('dragging');
    if (!cancelled && !d.moved && d.card) openCard(d.card.dataset.id);
  };
  viewport.addEventListener('pointerup', (e) => endDrag(e, false));
  viewport.addEventListener('pointercancel', (e) => endDrag(e, true));

  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (flying) return;
    const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.s * k));
    const wx = (e.clientX - view.x) / view.s;
    const wy = (e.clientY - view.y) / view.s;
    view.s = s;
    view.x = e.clientX - wx * s;
    view.y = e.clientY - wy * s;
    applyView();
  }, { passive: false });

  // ---- 全画面と行き来するアニメーション ----

  function makeFlying(id, r) {
    const f = document.createElement('div');
    f.className = 'flying';
    fillThumb(f, nodes[id]);
    setRect(f, r);
    document.body.appendChild(f);
    return f;
  }

  function setRect(el, r) {
    el.style.left = r.x + 'px';
    el.style.top = r.y + 'px';
    el.style.width = r.w + 'px';
    el.style.height = r.h + 'px';
  }

  const EASE = 'cubic-bezier(.2,.7,.2,1)';
  const transition = (ms) => `left ${ms}ms ${EASE}, top ${ms}ms ${EASE}, width ${ms}ms ${EASE}, height ${ms}ms ${EASE}, border-radius ${ms}ms ${EASE}`;

  async function openCard(id) {
    if (!nodes[id] || flying) return;
    flying = true;
    const f = makeFlying(id, cardScreenRect(id));
    f.style.borderRadius = 10 * view.s + 'px';
    await nextFrame();
    f.style.transition = transition(380);
    setRect(f, { x: 0, y: 0, w: innerWidth, h: innerHeight });
    f.style.borderRadius = '0';
    await sleep(400);
    if (EXT) {
      await chrome.runtime.sendMessage({ type: 'openNode', id }).catch(() => {});
      // タブが切り替わって見えなくなってから片付ける
      await sleep(document.visibilityState === 'hidden' ? 50 : 600);
    } else {
      await sleep(500); // 見本では開かずに戻る
    }
    f.style.transition = 'opacity .25s';
    f.style.opacity = '0';
    await sleep(260);
    f.remove();
    flying = false;
  }

  // 閲覧ページの「履歴」ボタンで戻ってきたとき: そのページが全画面から縮んで元の位置へ
  async function playReturn() {
    if (!EXT) return;
    const { returnFrom } = await chrome.storage.session.get('returnFrom');
    if (!returnFrom) return;
    await chrome.storage.session.remove('returnFrom');
    await loadData();
    render();
    if (!nodes[returnFrom]) return;
    centerOn(returnFrom, Math.max(view.s, 0.9));
    const f = makeFlying(returnFrom, { x: 0, y: 0, w: innerWidth, h: innerHeight });
    f.style.borderRadius = '0';
    flying = true;
    await nextFrame();
    f.style.transition = transition(420);
    setRect(f, cardScreenRect(returnFrom));
    f.style.borderRadius = 10 * view.s + 'px';
    await sleep(440);
    f.remove();
    flying = false;
  }

  // ---- 更新 ----

  let renderTimer = 0;
  function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 60);
  }

  if (EXT) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.nodes) {
        nodes = changes.nodes.newValue || {};
        if (!Object.keys(nodes).length) thumbs = new Map();
        scheduleRender();
      }
      if (area === 'session' && changes.tabCurrent) {
        tabCurrent = changes.tabCurrent.newValue || {};
        scheduleRender();
      }
    });
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'thumb') {
        ThumbDB.get(msg.id).then((v) => {
          if (v) {
            thumbs.set(msg.id, v);
            scheduleRender();
          }
        }, () => {});
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') playReturn();
    });
  }

  document.getElementById('latest').addEventListener('click', () => {
    const id = recentId();
    if (id) centerOn(id, 1);
  });
  document.getElementById('fit').addEventListener('click', fitAll);
  document.getElementById('clear').addEventListener('click', async () => {
    if (!confirm('履歴とサムネイルをすべて消去します。元に戻せません。よろしいですか?')) return;
    if (EXT) {
      await chrome.runtime.sendMessage({ type: 'clearHistory' }).catch(() => {});
    } else {
      nodes = {};
      thumbs = new Map();
      render();
    }
  });
  addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input, textarea')) return;
    if (e.key === '0') fitAll();
    if (e.key === 'Home') document.getElementById('latest').click();
  });

  // ---- 起動 ----

  (async () => {
    await loadData();
    render();
    let saved = null;
    try {
      saved = JSON.parse(sessionStorage.getItem('view') || 'null');
    } catch (_) {}
    if (saved) {
      Object.assign(view, saved);
      applyView();
    } else {
      const id = recentId();
      if (id) centerOn(id, 1);
      else applyView();
    }
    if (EXT && document.visibilityState === 'visible') playReturn();
  })();
})();
