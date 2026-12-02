(() => {
  if (window.top !== window || window.__historyWebLoaded) return;
  window.__historyWebLoaded = true;

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const alive = () => {
    try {
      return !!chrome.runtime && !!chrome.runtime.id;
    } catch (_) {
      return false;
    }
  };
  const send = (msg) => (alive() ? chrome.runtime.sendMessage(msg).catch(() => null) : Promise.resolve(null));
  // 背景タブなどで描画が止まっていても先へ進めるよう、時間でも抜ける
  const nextFrame = () => new Promise((r) => {
    requestAnimationFrame(() => requestAnimationFrame(r));
    setTimeout(r, 50);
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const faviconUrl = (url) => {
    try {
      return chrome.runtime.getURL('/_favicon/') + '?pageUrl=' + encodeURIComponent(url) + '&size=32';
    } catch (_) {
      return '';
    }
  };
  const hostOf = (url) => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch (_) {
      return url;
    }
  };

  // ---- Shadow DOM の土台 ----

  const host = document.createElement('history-web-root');
  host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; }
      .btn {
        position: fixed; pointer-events: auto; display: flex; align-items: center; gap: 6px;
        height: 36px; padding: 0 14px 0 10px; border: 0; border-radius: 18px;
        background: rgba(20, 22, 28, .86); color: #fff; cursor: pointer; touch-action: none;
        font: 600 13px/1 system-ui, -apple-system, "Segoe UI", sans-serif; letter-spacing: .02em;
        box-shadow: 0 4px 16px rgba(0,0,0,.28), 0 0 0 1px rgba(255,255,255,.12) inset;
        backdrop-filter: blur(8px); user-select: none; transition: background .15s, transform .15s;
      }
      .btn:hover { background: rgba(38, 42, 54, .94); transform: translateY(-1px); }
      .btn svg { width: 18px; height: 18px; }
      .overlay {
        position: fixed; inset: 0; pointer-events: auto; overflow: hidden;
        background-color: #12141a;
        background-image: radial-gradient(rgba(255,255,255,.07) 1px, transparent 1px);
        background-size: 24px 24px;
        transition: opacity .25s;
      }
      .card {
        position: absolute; overflow: hidden; border-radius: 10px; background: #fff;
        box-shadow: 0 10px 30px rgba(0,0,0,.45), 0 0 0 1px rgba(255,255,255,.08);
        will-change: left, top, width, height;
      }
      .card img.shot { width: 100%; height: 100%; object-fit: cover; object-position: top; display: block; }
      .placeholder {
        position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center;
        justify-content: center; gap: 10px; padding: 16px; background: #f4f5f8; color: #333;
        font: 600 14px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; text-align: center;
      }
      .placeholder img { width: 32px; height: 32px; }
      .placeholder .t { max-height: 3.9em; overflow: hidden; }
      .placeholder .h { font-weight: 400; font-size: 12px; color: #777; }
      .label {
        position: absolute; color: #d8dbe3; font: 500 12px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; transition: opacity .2s;
      }
      svg.lines { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
      svg.lines path { fill: none; stroke: #7aa2ff; stroke-width: 2.5; stroke-linecap: round; }
      .parent { opacity: .45; }
      .loading {
        position: absolute; left: 0; top: 0; height: 3px; width: 30%;
        background: #7aa2ff; opacity: 0; transition: opacity .2s;
      }
      .loading.on { opacity: 1; animation: hw-load 1.1s ease-in-out infinite; }
      @keyframes hw-load { 0% { left: -30%; } 100% { left: 100%; } }
    </style>
    <button class="btn" type="button" title="履歴グラフに戻る">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <rect x="2.5" y="4" width="6" height="5" rx="1.2"/><rect x="15.5" y="3" width="6" height="5" rx="1.2"/>
        <rect x="15.5" y="15" width="6" height="5" rx="1.2"/>
        <path d="M8.5 6.5h3c1.5 0 2 .5 2 2v8c0 1.5.5 1.5 2 1.5"/><path d="M13.5 5.5h2"/>
      </svg>
      履歴
    </button>`;
  const btn = root.querySelector('.btn');

  function mount() {
    if (!host.isConnected) (document.body || document.documentElement).appendChild(host);
  }
  mount();
  setInterval(mount, 2000); // ページ側で消されたら付け直す

  // ---- 「履歴」ボタン(ドラッグで移動できる) ----

  let pos = { right: 18, bottom: 18 };
  const placeButton = () => {
    const w = btn.offsetWidth || 80;
    const h = btn.offsetHeight || 36;
    pos.right = Math.min(Math.max(pos.right, 4), innerWidth - w - 4);
    pos.bottom = Math.min(Math.max(pos.bottom, 4), innerHeight - h - 4);
    btn.style.right = pos.right + 'px';
    btn.style.bottom = pos.bottom + 'px';
  };
  placeButton();
  if (alive()) {
    chrome.storage.local.get('buttonPos').then(({ buttonPos }) => {
      if (buttonPos) pos = buttonPos;
      placeButton();
    }, () => {});
  }
  addEventListener('resize', placeButton);

  let drag = null;
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, right: pos.right, bottom: pos.bottom, moved: false };
    btn.setPointerCapture(e.pointerId);
  });
  btn.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    pos = { right: drag.right - dx, bottom: drag.bottom - dy };
    placeButton();
  });
  btn.addEventListener('pointerup', () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved) {
      if (alive()) chrome.storage.local.set({ buttonPos: pos }).catch(() => {});
      return;
    }
    send({ type: 'showGraph' });
  });
  btn.addEventListener('pointercancel', () => { drag = null; });

  // ---- サムネイル撮影 ----

  let busy = false; // リンクのアニメーション中

  // store: サムネイルとして保存するか。保存するときはボタンが写らないよう隠してから撮る
  async function capture(withContext, store = true) {
    if (!alive()) return null;
    if (store) {
      btn.style.visibility = 'hidden';
      await nextFrame();
    }
    try {
      return await send({ type: 'capture', withContext, store });
    } finally {
      if (store && !busy) btn.style.visibility = '';
    }
  }

  let captureTimer = 0;
  function scheduleCapture(ms) {
    clearTimeout(captureTimer);
    captureTimer = setTimeout(() => {
      if (document.visibilityState === 'visible' && !busy) capture(false);
    }, ms);
  }

  if (document.readyState === 'complete') scheduleCapture(600);
  else addEventListener('load', () => scheduleCapture(600), { once: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleCapture(400);
  });
  if (alive()) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'requestCapture') scheduleCapture(800);
    });
  }

  // ---- リンククリック: 縮んで履歴に戻り、右に新しいページが開いて広がる ----

  function findLink(e) {
    for (const n of e.composedPath()) {
      if (n instanceof HTMLAnchorElement || n instanceof HTMLAreaElement) return n;
      if (n === document.body) break;
    }
    return null;
  }

  function shouldAnimate(e, a) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
    if (!a || !a.href || a.hasAttribute('download')) return false;
    const base = document.querySelector('base[target]');
    const target = (a.getAttribute('target') || (base && base.getAttribute('target')) || '').toLowerCase();
    if (target && !['_self', '_top', '_parent'].includes(target)) return false;
    let url;
    try {
      url = new URL(a.href, location.href);
    } catch (_) {
      return false;
    }
    if (!/^https?:$/.test(url.protocol)) return false;
    const here = location.href.split('#')[0];
    if (url.href.split('#')[0] === here) return false; // 同じページ内の移動
    return true;
  }

  // リンクに乗ったら先に画面を撮っておき、クリックしたらすぐ動き出せるようにする
  let shotCache = null;
  let preTimer = 0;
  let prePending = null;
  let lastPre = 0;
  const viewKey = () => [location.href, scrollX, scrollY, innerWidth, innerHeight].join('|');
  const freshShot = () => (shotCache && shotCache.key === viewKey() && Date.now() - shotCache.time < 8000 ? shotCache.shot : null);

  function precapture() {
    if (busy || prePending || freshShot() || document.visibilityState !== 'visible' || !alive()) return prePending;
    if (Date.now() - lastPre < 600) return null; // captureVisibleTab の回数制限に配慮
    lastPre = Date.now();
    const key = viewKey();
    prePending = capture(true, false).then((shot) => {
      if (shot && shot.full && key === viewKey()) shotCache = { key, shot, time: Date.now() };
      return shot;
    }).finally(() => { prePending = null; });
    return prePending;
  }

  const plainLink = (e) => {
    const a = findLink(e);
    return a && shouldAnimate({ defaultPrevented: false, button: 0 }, a) ? a : null;
  };
  addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse' || reducedMotion.matches || !plainLink(e)) return;
    clearTimeout(preTimer);
    preTimer = setTimeout(precapture, 90);
  }, true);
  addEventListener('pointerdown', (e) => {
    if (e.button === 0 && !reducedMotion.matches && plainLink(e)) precapture();
  }, true);
  addEventListener('scroll', () => { shotCache = null; }, { passive: true, capture: true });

  addEventListener('click', (e) => {
    if (busy || reducedMotion.matches || !alive()) return;
    const a = findLink(e);
    if (!shouldAnimate(e, a)) return;
    e.preventDefault();
    const label = (a.innerText || a.getAttribute('aria-label') || a.title || '').trim().replace(/\s+/g, ' ');
    animateTo(a.href, label.slice(0, 120));
  });

  function rect(el, r) {
    el.style.left = r.x + 'px';
    el.style.top = r.y + 'px';
    el.style.width = r.w + 'px';
    el.style.height = r.h + 'px';
  }

  function makePlaceholder(title, url) {
    const ph = document.createElement('div');
    ph.className = 'placeholder';
    const icon = document.createElement('img');
    icon.src = faviconUrl(url);
    icon.alt = '';
    const t = document.createElement('div');
    t.className = 't';
    t.textContent = title || hostOf(url);
    const h = document.createElement('div');
    h.className = 'h';
    h.textContent = hostOf(url);
    ph.append(icon, t, h);
    return ph;
  }

  function makeLabel(text, r) {
    const l = document.createElement('div');
    l.className = 'label';
    l.textContent = text;
    l.style.left = r.x + 'px';
    l.style.top = r.y + r.h + 8 + 'px';
    l.style.width = r.w + 'px';
    return l;
  }

  const ease = 'cubic-bezier(.2,.7,.2,1)';
  const setTransition = (el, ms) => {
    el.style.transition = `left ${ms}ms ${ease}, top ${ms}ms ${ease}, width ${ms}ms ${ease}, height ${ms}ms ${ease}, border-radius ${ms}ms ${ease}, opacity ${ms}ms`;
  };

  async function animateTo(href, label) {
    busy = true;
    const W = innerWidth;
    const H = innerHeight;
    const go = () => location.assign(href);

    // 1. いまの画面(リンクに乗ったときに撮ってあればそれを使う。遅いときは撮らずに進む)
    let shot = freshShot();
    if (!shot) {
      const pending = prePending || capture(true, false);
      shot = await Promise.race([pending, sleep(250).then(() => null)]);
    }
    shotCache = null;

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const cw = Math.max(160, Math.min(300, W * 0.24));
    const ch = cw * 0.625;
    const gap = Math.max(60, cw * 0.4);
    const cy = H / 2 - ch / 2;
    const curR = { x: W / 2 - cw - gap / 2, y: cy, w: cw, h: ch };
    const nextR = { x: W / 2 + gap / 2, y: cy, w: cw, h: ch };
    const parentR = { x: curR.x - cw - gap, y: cy, w: cw, h: ch };
    const full = { x: 0, y: 0, w: W, h: H };

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'lines');
    const edge = (a, b) => {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x;
      const y2 = b.y + b.h / 2;
      const mx = (x1 + x2) / 2;
      p.setAttribute('d', `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`);
      svg.appendChild(p);
      return p;
    };

    // 親ページ(あれば左に薄く)
    if (shot && shot.parent && parentR.x + cw > 0) {
      const pc = document.createElement('div');
      pc.className = 'card parent';
      rect(pc, parentR);
      if (shot.parent.thumb) {
        const img = document.createElement('img');
        img.className = 'shot';
        img.src = shot.parent.thumb;
        pc.appendChild(img);
      } else {
        pc.appendChild(makePlaceholder(shot.parent.title, shot.parent.url));
      }
      const pl = makeLabel(shot.parent.title || hostOf(shot.parent.url), parentR);
      pl.classList.add('parent');
      overlay.append(pc, pl);
      edge(parentR, curR).classList.add('parent');
    }

    const newEdge = edge(curR, nextR);
    overlay.prepend(svg);

    // いまのページ
    const cur = document.createElement('div');
    cur.className = 'card';
    rect(cur, full);
    cur.style.borderRadius = '0';
    if (shot && shot.full) {
      const img = document.createElement('img');
      img.className = 'shot';
      img.src = shot.full;
      cur.appendChild(img);
    } else {
      cur.appendChild(makePlaceholder(document.title, location.href));
    }
    const curLabel = makeLabel(document.title || hostOf(location.href), curR);
    curLabel.style.opacity = '0';
    overlay.append(cur, curLabel);

    // 新しいページ
    const next = document.createElement('div');
    next.className = 'card';
    rect(next, nextR);
    next.style.opacity = '0';
    next.appendChild(makePlaceholder(label, href));
    const bar = document.createElement('div');
    bar.className = 'loading';
    next.appendChild(bar);
    const nextLabel = makeLabel(label || hostOf(href), nextR);
    nextLabel.style.opacity = '0';
    overlay.append(next, nextLabel);

    root.appendChild(overlay);
    btn.style.visibility = 'hidden';
    // アニメーションを待たずに裏で読み込みを始める。読み込めた時点で新しいページに切り替わる
    go();

    const total = newEdge.getTotalLength();
    newEdge.style.strokeDasharray = String(total);
    newEdge.style.strokeDashoffset = String(total);
    svg.querySelectorAll('path.parent').forEach((p) => { p.style.opacity = '0'; });

    // 2. 画面が縮んでカードになる
    await nextFrame();
    setTransition(cur, 260);
    rect(cur, curR);
    cur.style.borderRadius = '10px';
    svg.querySelectorAll('path.parent').forEach((p) => {
      p.style.transition = 'opacity .25s';
      p.style.opacity = '1';
    });
    await sleep(230);
    curLabel.style.opacity = '1';

    // 3. 右へ線が伸びて、新しいカードが現れる
    newEdge.style.transition = 'stroke-dashoffset 160ms ease-out';
    newEdge.style.strokeDashoffset = '0';
    await sleep(90);
    setTransition(next, 150);
    next.style.opacity = '1';
    nextLabel.style.opacity = '1';
    await sleep(140);

    // 4. 新しいカードが画面いっぱいに広がり、実際に移動する
    for (const el of overlay.querySelectorAll('.label, .card')) {
      if (el !== next) {
        el.style.transition = 'opacity .2s';
        el.style.opacity = '0';
      }
    }
    svg.style.transition = 'opacity .2s';
    svg.style.opacity = '0';
    setTransition(next, 240);
    next.style.zIndex = '2';
    rect(next, full);
    next.style.borderRadius = '0';
    await sleep(240);
    bar.classList.add('on'); // まだ読み込み中なら、読み込み中の表示のまま待つ

    // 移動しなかった(ダウンロードやキャンセル)ときは元に戻す。クリックでも閉じられる
    const dismiss = () => {
      if (!overlay.isConnected) return;
      overlay.style.opacity = '0';
      setTimeout(() => cleanup(overlay), 260);
    };
    overlay.addEventListener('click', dismiss);
    setTimeout(dismiss, 10000);
  }

  function cleanup(overlay) {
    overlay.remove();
    btn.style.visibility = '';
    busy = false;
  }

  // 戻るでこのページが bfcache から復元されたとき、アニメーションを消す
  addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    root.querySelectorAll('.overlay').forEach(cleanup);
    scheduleCapture(400);
  });
})();
