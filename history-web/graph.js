(() => {
  const EXT = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id;
  const COL = 340; // 列の間隔(カード幅 240 + 線)
  const ROW = 210; // 行の間隔(サムネイル 150 + タイトル)
  const CARD_W = 240;
  const THUMB_H = 150;
  const CARD_H = 196; // サムネイル + タイトル 2 行
  const GROUP_PAD = 28;
  const GROUP_HEAD = 52;
  const GROUP_COLLAPSED_W = 380;
  const TREE_GAP = 60; // 木と木の間
  const MIN_SCALE = 0.08;
  const MAX_SCALE = 2.5;

  const viewport = document.getElementById('viewport');
  const world = document.getElementById('world');
  const groupsEl = document.getElementById('groups');
  const edgesSvg = document.getElementById('edges');
  const cardsEl = document.getElementById('cards');
  const emptyEl = document.getElementById('empty');
  const countEl = document.getElementById('count');
  const selBar = document.getElementById('selbar');
  const selCount = document.getElementById('selcount');
  const groupMenu = document.getElementById('groupMenu');
  const importBtn = document.getElementById('importBtn');
  const importMenu = document.getElementById('importMenu');
  const toastEl = document.getElementById('toast');

  let nodes = {};
  let groups = {};
  let tabCurrent = {};
  let thumbs = new Map();
  let pos = {};
  let frames = [];
  let bounds = { w: 0, h: 0 };
  const cardEls = new Map();
  const frameEls = new Map();
  const selected = new Set();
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
    const [{ nodes: n = {}, groups: g = {} }, { tabCurrent: tc = {} }] = await Promise.all([
      chrome.storage.local.get(['nodes', 'groups']),
      chrome.storage.session.get('tabCurrent'),
    ]);
    nodes = n;
    groups = g;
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
      ['旅行の計画', 'https://travel.example.com/'],
      ['京都の紅葉スポット', 'https://travel.example.com/kyoto/autumn'],
    ];
    const parents = [null, 0, 1, 2, 1, 0, 5, null, 7, 8, 8, null, 11];
    const t0 = Date.now() - 3600e3;
    nodes = {};
    thumbs = new Map();
    pages.forEach(([title, url], i) => {
      const id = 'd' + i;
      nodes[id] = { id, title, url, parentId: parents[i] == null ? null : 'd' + parents[i], tabId: 1, time: t0 + i * 60e3 };
      thumbs.set(id, demoThumb(title, url));
    });
    groups = { gdemo: { id: 'gdemo', name: '料理', color: '#5cc8a8', collapsed: false, time: t0 } };
    nodes.d7.groupId = 'gdemo';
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

  // 編集は background に頼む(見本のときはここで直接)
  async function mutate(type, payload) {
    if (EXT) {
      await chrome.runtime.sendMessage({ type, ...payload }).catch(() => {});
      return;
    }
    const st = { nodes, groups, tabCurrent, tabStack: {}, pendingOpen: {}, openerNode: {} };
    if (type === 'deleteNode') HistoryModel.deleteNode(st, payload.id);
    if (type === 'setGroup') HistoryModel.setGroup(st, payload.ids, payload.target);
    if (type === 'updateGroup') HistoryModel.updateGroup(st, payload.id, payload.patch);
    if (type === 'deleteGroup') HistoryModel.deleteGroup(st, payload.id);
    groups = st.groups;
    render();
  }

  // ---- レイアウト ----
  // 木とグループを時系列で上から並べる。木の中は深くなるほど右へ。グループは枠で囲む。

  function layout() {
    const list = Object.values(nodes).sort((a, b) => a.time - b.time);
    const kids = {};
    const roots = [];
    for (const n of list) {
      if (n.parentId && nodes[n.parentId]) (kids[n.parentId] = kids[n.parentId] || []).push(n.id);
      else roots.push(n.id);
    }

    const sections = [];
    const groupSec = new Map();
    for (const r of roots) {
      const gid = nodes[r].groupId;
      if (gid && groups[gid]) {
        let sec = groupSec.get(gid);
        if (!sec) {
          sec = { gid, roots: [] };
          groupSec.set(gid, sec);
          sections.push(sec);
        }
        sec.roots.push(r);
      } else {
        sections.push({ gid: null, roots: [r] });
      }
    }

    pos = {};
    frames = [];
    let y = 0;
    let maxX = 0;
    for (const sec of sections) {
      if (!sec.gid) {
        const t = placeTree(sec.roots[0], 0, y, kids, true);
        maxX = Math.max(maxX, t.right);
        y = t.bottom + TREE_GAP;
        continue;
      }
      const g = groups[sec.gid];
      const top = y;
      if (g.collapsed) {
        let count = 0;
        for (const r of sec.roots) count += placeTree(r, 0, 0, kids, false).count;
        frames.push({ gid: sec.gid, x: 0, y: top, w: GROUP_COLLAPSED_W, h: GROUP_HEAD, count });
        maxX = Math.max(maxX, GROUP_COLLAPSED_W);
        y = top + GROUP_HEAD + TREE_GAP;
        continue;
      }
      let cy = top + GROUP_HEAD;
      let right = 0;
      let count = 0;
      for (const r of sec.roots) {
        const t = placeTree(r, GROUP_PAD, cy, kids, true);
        right = Math.max(right, t.right);
        count += t.count;
        cy = t.bottom + TREE_GAP / 2;
      }
      const bottom = cy - TREE_GAP / 2 + GROUP_PAD;
      const w = Math.max(GROUP_COLLAPSED_W, right + GROUP_PAD);
      frames.push({ gid: sec.gid, x: 0, y: top, w, h: bottom - top, count });
      maxX = Math.max(maxX, w);
      y = bottom + TREE_GAP;
    }
    bounds = { w: maxX, h: Math.max(0, y - TREE_GAP) };
  }

  // 1つの木を (x0, y0) から並べる。深い履歴でも溢れないよう、再帰ではなくスタックで。
  function placeTree(root, x0, y0, kids, visible) {
    let cursor = y0;
    let count = 0;
    let right = x0 + CARD_W;
    const stack = [{ id: root, depth: 0, done: false }];
    while (stack.length) {
      const item = stack.pop();
      const ch = kids[item.id] || [];
      if (!item.done) count++;
      const x = x0 + item.depth * COL;
      if (!ch.length) {
        if (visible) pos[item.id] = { x, y: cursor };
        cursor += ROW;
        right = Math.max(right, x + CARD_W);
      } else if (!item.done) {
        item.done = true;
        stack.push(item);
        for (let i = ch.length - 1; i >= 0; i--) stack.push({ id: ch[i], depth: item.depth + 1, done: false });
      } else if (visible) {
        pos[item.id] = { x, y: (pos[ch[0]].y + pos[ch[ch.length - 1]].y) / 2 };
      }
    }
    return { bottom: cursor - ROW + CARD_H, right, count };
  }

  // ---- 描画 ----

  function recentId() {
    let best = null;
    for (const n of Object.values(nodes)) if (!best || n.time > best.time) best = n;
    return best && best.id;
  }

  function fillThumb(box, node) {
    box.querySelectorAll('img.shot, .placeholder').forEach((el) => el.remove());
    const src = thumbs.get(node.id);
    if (src) {
      const img = document.createElement('img');
      img.className = 'shot';
      img.src = src;
      img.alt = '';
      img.draggable = false;
      box.prepend(img);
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
    box.prepend(ph);
  }

  function makeCard(node) {
    const el = document.createElement('div');
    el.className = 'card';
    el.dataset.id = node.id;
    el.innerHTML =
      '<div class="thumb"><button class="del" type="button" title="この履歴を消す" aria-label="この履歴を消す">×</button></div>' +
      '<div class="meta"><img alt=""><div class="text"><div class="title"></div><div class="host"></div></div></div>';
    el.querySelector('.del').addEventListener('click', (e) => {
      e.stopPropagation();
      selected.delete(node.id);
      mutate('deleteNode', { id: node.id });
    });
    return el;
  }

  function makeFrame(gid) {
    const el = document.createElement('div');
    el.className = 'group';
    el.innerHTML =
      '<div class="group-head">' +
      '<button class="toggle" type="button" title="折りたたむ / 広げる"></button>' +
      '<span class="name" title="ダブルクリックで名前を変更"></span>' +
      '<span class="gcount"></span>' +
      '<button class="rename" type="button" title="名前を変更">✎</button>' +
      '<button class="ungroup" type="button" title="グループを解除(ページは消えません)">×</button>' +
      '</div>';
    const rename = () => {
      const g = groups[gid];
      if (!g) return;
      const name = prompt('グループの名前', g.name);
      if (name && name.trim()) mutate('updateGroup', { id: gid, patch: { name } });
    };
    el.querySelector('.toggle').addEventListener('click', () => {
      const g = groups[gid];
      if (g) mutate('updateGroup', { id: gid, patch: { collapsed: !g.collapsed } });
    });
    el.querySelector('.name').addEventListener('dblclick', rename);
    el.querySelector('.rename').addEventListener('click', rename);
    el.querySelector('.ungroup').addEventListener('click', () => mutate('deleteGroup', { id: gid }));
    return el;
  }

  function render() {
    layout();
    const live = new Set(Object.values(tabCurrent));
    const recent = recentId();
    const ids = Object.keys(nodes);
    emptyEl.hidden = ids.length > 0;
    countEl.textContent = ids.length ? `${ids.length} ページ` : '';
    for (const id of [...selected]) if (!nodes[id]) selected.delete(id);

    // グループの枠
    const seenFrames = new Set();
    for (const f of frames) {
      const g = groups[f.gid];
      let el = frameEls.get(f.gid);
      if (!el) {
        el = makeFrame(f.gid);
        frameEls.set(f.gid, el);
        groupsEl.appendChild(el);
      }
      seenFrames.add(f.gid);
      el.style.transform = `translate(${f.x}px, ${f.y}px)`;
      el.style.width = f.w + 'px';
      el.style.height = f.h + 'px';
      el.style.setProperty('--gc', g.color || '#7aa2ff');
      el.classList.toggle('collapsed', !!g.collapsed);
      el.querySelector('.toggle').textContent = g.collapsed ? '▸' : '▾';
      el.querySelector('.name').textContent = g.name;
      el.querySelector('.gcount').textContent = `${f.count} ページ`;
    }
    for (const [gid, el] of frameEls) {
      if (!seenFrames.has(gid)) {
        el.remove();
        frameEls.delete(gid);
      }
    }

    // カード
    for (const [id, el] of cardEls) {
      if (!nodes[id]) {
        el.remove();
        cardEls.delete(id);
      }
    }
    for (const id of ids) {
      const node = nodes[id];
      const p = pos[id];
      let el = cardEls.get(id);
      if (!p) {
        if (el) el.hidden = true; // 折りたたんだグループの中
        continue;
      }
      if (!el) {
        el = makeCard(node);
        cardEls.set(id, el);
        cardsEl.appendChild(el);
      }
      el.hidden = false;
      el.style.transform = `translate(${p.x}px, ${p.y}px)`;
      el.classList.toggle('live', live.has(id));
      el.classList.toggle('recent', id === recent && !live.has(id));
      el.classList.toggle('selected', selected.has(id));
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

    // 線
    const paths = [];
    for (const id of ids) {
      const n = nodes[id];
      if (!n.parentId || !pos[n.parentId] || !pos[id]) continue;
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

    updateSelBar();
  }

  // ---- 選択とグループ化 ----

  function updateSelBar() {
    selBar.hidden = selected.size === 0;
    selCount.textContent = `${selected.size} 枚を選択中`;
    if (!selected.size) groupMenu.hidden = true;
  }

  function toggleSelect(id) {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    const el = cardEls.get(id);
    if (el) el.classList.toggle('selected', selected.has(id));
    updateSelBar();
  }

  function clearSelection() {
    selected.clear();
    for (const el of cardEls.values()) el.classList.remove('selected');
    updateSelBar();
  }

  function openGroupMenu() {
    groupMenu.textContent = '';
    const add = (label, fn, cls) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      if (cls) b.className = cls;
      b.addEventListener('click', async () => {
        groupMenu.hidden = true;
        await fn();
      });
      groupMenu.appendChild(b);
      return b;
    };
    add('＋ 新しいグループ…', async () => {
      const name = prompt('新しいグループの名前', '');
      if (name === null) return;
      await mutate('setGroup', { ids: [...selected], target: { name } });
      clearSelection();
    });
    const list = Object.values(groups).sort((a, b) => a.time - b.time);
    for (const g of list) {
      const b = add(g.name, async () => {
        await mutate('setGroup', { ids: [...selected], target: g.id });
        clearSelection();
      });
      b.style.setProperty('--gc', g.color);
      b.classList.add('existing');
    }
    add('グループから外す', async () => {
      await mutate('setGroup', { ids: [...selected], target: null });
      clearSelection();
    }, 'muted');
    groupMenu.hidden = false;
  }

  document.getElementById('groupBtn').addEventListener('click', () => {
    if (groupMenu.hidden) openGroupMenu();
    else groupMenu.hidden = true;
  });
  document.getElementById('unselect').addEventListener('click', clearSelection);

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
    if (!p) return false;
    if (scale) view.s = scale;
    view.x = innerWidth / 2 - (p.x + CARD_W / 2) * view.s;
    view.y = innerHeight / 2 - (p.y + THUMB_H / 2) * view.s;
    applyView();
    return true;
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
    if (e.target.closest('button, .group-head .name')) return; // ボタンは普通に押せるように
    if (!groupMenu.hidden) groupMenu.hidden = true;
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
    if (cancelled || d.moved) return;
    if (!d.card) {
      if (selected.size && !(e.ctrlKey || e.metaKey || e.shiftKey)) clearSelection();
      return;
    }
    const id = d.card.dataset.id;
    if (e.ctrlKey || e.metaKey || e.shiftKey || selected.size) toggleSelect(id);
    else openCard(id);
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
    if (!nodes[id] || !pos[id] || flying) return;
    flying = true;
    // 広がっている間に、裏で(まだ表に出さずに)タブを開いて読み込んでおく
    const opening = EXT ? chrome.runtime.sendMessage({ type: 'openNode', id, active: false }).catch(() => null) : null;
    const f = makeFlying(id, cardScreenRect(id));
    f.style.borderRadius = 10 * view.s + 'px';
    await nextFrame();
    f.style.transition = transition(320);
    setRect(f, { x: 0, y: 0, w: innerWidth, h: innerHeight });
    f.style.borderRadius = '0';
    await sleep(330);
    if (opening) {
      const tabId = await opening;
      if (tabId != null) await chrome.runtime.sendMessage({ type: 'focusTab', tabId }).catch(() => {});
      await sleep(document.visibilityState === 'hidden' ? 50 : 400);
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
    if (!nodes[returnFrom] || !centerOn(returnFrom, Math.max(view.s, 0.9))) return;
    const f = makeFlying(returnFrom, { x: 0, y: 0, w: innerWidth, h: innerHeight });
    f.style.borderRadius = '0';
    flying = true;
    await nextFrame();
    f.style.transition = transition(380);
    setRect(f, cardScreenRect(returnFrom));
    f.style.borderRadius = 10 * view.s + 'px';
    await sleep(400);
    f.remove();
    flying = false;
  }

  // ---- 更新 ----

  let renderTimer = 0;
  function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 40);
  }

  if (EXT) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes.nodes || changes.groups)) {
        if (changes.nodes) nodes = changes.nodes.newValue || {};
        if (changes.groups) groups = changes.groups.newValue || {};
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

  // ---- 過去の履歴の読み込み ----

  let toastTimer = 0;
  function toast(text, ms = 5000) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    if (ms) toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
  }

  importBtn.addEventListener('click', () => {
    groupMenu.hidden = true;
    importMenu.hidden = !importMenu.hidden;
  });
  importMenu.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-days]');
    if (!b) return;
    importMenu.hidden = true;
    if (!EXT) {
      toast('過去の履歴の読み込みは、拡張機能として開いたときだけ使えます。');
      return;
    }
    const label = b.textContent;
    importBtn.disabled = true;
    toast(`${label}の履歴を読み込んでいます…`, 0);
    try {
      const r = await chrome.runtime.sendMessage({ type: 'importHistory', days: Number(b.dataset.days) });
      if (!r) throw new Error('no result');
      let text = r.added ? `${label}の履歴から ${r.added} ページを追加しました。` : `${label}の履歴に、新しく追加するページはありませんでした。`;
      if (r.limited) text += ` 訪問が ${r.total} 件と多いため、新しい方から 2000 件までを対象にしました。`;
      toast(text);
      if (r.added) {
        await loadData();
        render();
        fitAll();
      }
    } catch (_) {
      toast('履歴を読み込めませんでした。');
    } finally {
      importBtn.disabled = false;
    }
  });
  addEventListener('pointerdown', (e) => {
    if (!importMenu.hidden && !e.target.closest('#importMenu, #importBtn')) importMenu.hidden = true;
  }, true);

  document.getElementById('latest').addEventListener('click', () => {
    const id = recentId();
    if (id) centerOn(id, 1);
  });
  document.getElementById('fit').addEventListener('click', fitAll);
  document.getElementById('clear').addEventListener('click', async () => {
    if (!confirm('履歴とサムネイルをすべて消去します。元に戻せません。よろしいですか?')) return;
    clearSelection();
    if (EXT) {
      await chrome.runtime.sendMessage({ type: 'clearHistory' }).catch(() => {});
    } else {
      nodes = {};
      groups = {};
      thumbs = new Map();
      render();
    }
  });
  addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input, textarea')) return;
    if (e.key === 'Escape') {
      groupMenu.hidden = true;
      importMenu.hidden = true;
      clearSelection();
    }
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
      if (!id || !centerOn(id, 1)) applyView();
    }
    if (EXT && document.visibilityState === 'visible') playReturn();
  })();
})();
