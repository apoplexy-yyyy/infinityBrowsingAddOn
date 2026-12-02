importScripts('db.js', 'model.js');

const GRAPH_URL = chrome.runtime.getURL('graph.html');
const STACK_LIMIT = 100;
const THUMB_W = 400;
const THUMB_H = 250; // カードと同じ 16:10。下ははみ出した分を切り落とす
const CAPTURE_GAP_MS = 550; // captureVisibleTab は 1 秒あたり 2 回まで

const isWeb = (url) => /^https?:/i.test(url || '');
const stripHash = (url) => (url || '').split('#')[0];
const sameUrl = (a, b) => stripHash(a) === stripHash(b);

// 状態の読み書きは必ずこの列で 1 つずつ行い、イベントが重なっても壊れないようにする。
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn);
  queue = run.catch((e) => console.warn('[history-web]', e));
  return run;
}

async function load() {
  const { nodes = {}, seq = 0, groups = {}, ignored = [] } = await chrome.storage.local.get(['nodes', 'seq', 'groups', 'ignored']);
  const s = await chrome.storage.session.get(['tabCurrent', 'tabStack', 'pendingOpen', 'openerNode']);
  return {
    nodes,
    seq,
    groups,
    ignored, // 消したカード(過去の履歴を読み込み直しても戻さない)
    tabCurrent: s.tabCurrent || {}, // tabId -> いま表示しているノード
    tabStack: s.tabStack || {}, // tabId -> そのタブで通ったノード(戻る/進む用)
    pendingOpen: s.pendingOpen || {}, // tabId -> 履歴ページから開いたノード
    openerNode: s.openerNode || {}, // tabId -> リンクから開かれたタブの親ノード
  };
}

async function save(st, { nodes = true } = {}) {
  if (nodes) await chrome.storage.local.set({ nodes: st.nodes, seq: st.seq, groups: st.groups, ignored: st.ignored });
  await chrome.storage.session.set({
    tabCurrent: st.tabCurrent,
    tabStack: st.tabStack,
    pendingOpen: st.pendingOpen,
    openerNode: st.openerNode,
  });
}

function setCurrent(st, tabId, id) {
  st.tabCurrent[tabId] = id;
  const stack = (st.tabStack[tabId] || []).filter((x) => x !== id);
  stack.push(id);
  st.tabStack[tabId] = stack.slice(-STACK_LIMIT);
  if (st.nodes[id]) st.nodes[id].tabId = Number(tabId);
}

function createNode(st, tabId, url, parentId, title) {
  const id = 'n' + (++st.seq);
  st.nodes[id] = {
    id,
    url,
    title: title || '',
    parentId: parentId && st.nodes[parentId] ? parentId : null,
    tabId: Number(tabId),
    time: Date.now(),
  };
  setCurrent(st, tabId, id);
  return id;
}

// ---- ページ移動の記録 ----

chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId !== 0 || !isWeb(d.url)) return;
  serial(async () => {
    const st = await load();
    const tabId = d.tabId;
    const type = d.transitionType;
    const quals = d.transitionQualifiers || [];
    const curId = st.tabCurrent[tabId];
    const cur = st.nodes[curId];

    // 履歴ページのカードから開いたタブ: 既存のノードに入り直す
    const pending = st.pendingOpen[tabId];
    if (pending) {
      delete st.pendingOpen[tabId];
      const node = st.nodes[pending];
      if (node && sameUrl(node.url, d.url)) {
        setCurrent(st, tabId, pending);
        return save(st);
      }
    }

    // 戻る / 進む: そのタブで通ったノードへ移るだけ
    if (quals.includes('forward_back') || type === 'back_forward') {
      const stack = st.tabStack[tabId] || [];
      for (let i = stack.length - 1; i >= 0; i--) {
        const n = st.nodes[stack[i]];
        if (n && sameUrl(n.url, d.url)) {
          setCurrent(st, tabId, n.id);
          return save(st);
        }
      }
    }

    // 再読み込みや同じ URL への移動はノードを増やさない
    if (cur && sameUrl(cur.url, d.url)) return save(st, { nodes: false });

    // 読み込み直後にスクリプトで転送された場合は、そのノードの URL を置き換える
    if (cur && quals.includes('client_redirect') && Date.now() - cur.time < 5000) {
      cur.url = d.url;
      cur.title = '';
      return save(st);
    }

    let parentId = null;
    const followed = ['link', 'form_submit'].includes(type) || quals.includes('client_redirect');
    if (followed) parentId = cur ? curId : st.openerNode[tabId] || null;
    else if (!cur && st.openerNode[tabId]) parentId = st.openerNode[tabId];
    delete st.openerNode[tabId];

    createNode(st, tabId, d.url, parentId);
    await save(st);
  });
});

// SPA の pushState / replaceState
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => {
  if (d.frameId !== 0 || !isWeb(d.url)) return;
  serial(async () => {
    const st = await load();
    const curId = st.tabCurrent[d.tabId];
    const cur = st.nodes[curId];
    if (cur && sameUrl(cur.url, d.url)) return;
    let samePage = false;
    if (cur) {
      try {
        const a = new URL(cur.url);
        const b = new URL(d.url);
        samePage = a.origin === b.origin && a.pathname === b.pathname;
      } catch (_) {}
    }
    if (samePage) {
      cur.url = d.url; // クエリだけ変わったときは同じノードのまま
    } else {
      createNode(st, d.tabId, d.url, cur ? curId : null);
    }
    await save(st);
    chrome.tabs.sendMessage(d.tabId, { type: 'requestCapture' }).catch(() => {});
  });
});

chrome.tabs.onCreated.addListener((tab) => {
  if (tab.openerTabId == null) return;
  serial(async () => {
    const st = await load();
    const parent = st.tabCurrent[tab.openerTabId];
    if (!parent || st.pendingOpen[tab.id]) return;
    st.openerNode[tab.id] = parent;
    await save(st, { nodes: false });
  });
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (!info.title) return;
  serial(async () => {
    const st = await load();
    const node = st.nodes[st.tabCurrent[tabId]];
    if (!node || !sameUrl(node.url, tab.url) || node.title === info.title) return;
    node.title = info.title;
    await save(st);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  serial(async () => {
    const st = await load();
    delete st.tabCurrent[tabId];
    delete st.tabStack[tabId];
    delete st.pendingOpen[tabId];
    delete st.openerNode[tabId];
    await save(st, { nodes: false });
  });
});

// ---- サムネイル ----

let captureQueue = Promise.resolve();
let lastCapture = 0;

function captureTab(windowId) {
  const run = captureQueue.then(async () => {
    const wait = lastCapture + CAPTURE_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 80 });
    } finally {
      lastCapture = Date.now();
    }
  });
  captureQueue = run.catch(() => {});
  return run;
}

async function shrink(dataUrl) {
  const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const scale = THUMB_W / bmp.width;
  const h = Math.min(THUMB_H, Math.round(bmp.height * scale));
  const canvas = new OffscreenCanvas(THUMB_W, h);
  canvas.getContext('2d').drawImage(bmp, 0, 0, bmp.width * scale, bmp.height * scale);
  bmp.close();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

async function handleCapture(sender, withContext, store) {
  const tab = sender.tab;
  if (!tab || sender.frameId !== 0) return null;
  const live = await chrome.tabs.get(tab.id).catch(() => null);
  if (!live || !live.active) return null;

  const full = await captureTab(live.windowId).catch(() => null);
  if (!full) return null;

  // 記録の処理が済んでから、いまのノードを決める
  const st = await serial(load);
  const id = st.tabCurrent[tab.id];
  const node = st.nodes[id];
  if (store && node && sameUrl(node.url, sender.url)) {
    try {
      const small = await shrink(full);
      await ThumbDB.put(id, small);
      chrome.runtime.sendMessage({ type: 'thumb', id }).catch(() => {});
      // 過去の履歴から読み込んだ同じページのカードにも、サムネイルがなければ使う
      const same = Object.values(st.nodes).filter((n) => n.imported && n.id !== id && sameUrl(n.url, node.url)).slice(0, 20);
      for (const n of same) {
        if (await ThumbDB.get(n.id).catch(() => true)) continue;
        await ThumbDB.put(n.id, small);
        chrome.runtime.sendMessage({ type: 'thumb', id: n.id }).catch(() => {});
      }
    } catch (e) {
      console.warn('[history-web] thumbnail', e);
    }
  }

  if (!withContext) return { ok: true };
  let parent = null;
  const p = node && st.nodes[node.parentId];
  if (p) parent = { title: p.title, url: p.url, thumb: (await ThumbDB.get(p.id).catch(() => null)) || null };
  return { full, parent };
}

// ---- タブの切り替え ----

async function focusTab(tab) {
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
}

async function showGraph(fromTab) {
  if (fromTab) {
    const st = await serial(load);
    const id = st.tabCurrent[fromTab.id];
    await chrome.storage.session.set({ returnFrom: id || null });
  }
  const tabs = await chrome.tabs.query({ url: GRAPH_URL });
  const tab = tabs.find((t) => fromTab && t.windowId === fromTab.windowId) || tabs[0];
  if (tab) return focusTab(tab);
  const opts = { url: GRAPH_URL };
  if (fromTab) {
    opts.windowId = fromTab.windowId;
    opts.index = fromTab.index;
  }
  await chrome.tabs.create(opts);
}

// active が false のときは裏で開くだけにして、タブ ID を返す(表に出すのは focusTab で)
function openNode(id, graphTab, active = true) {
  return serial(async () => {
    const st = await load();
    const node = st.nodes[id];
    if (!node) return null;
    const tabId = Object.keys(st.tabCurrent).find((t) => st.tabCurrent[t] === id);
    if (tabId) {
      const tab = await chrome.tabs.get(Number(tabId)).catch(() => null);
      if (tab) {
        if (active) await focusTab(tab);
        return tab.id;
      }
    }
    const opts = { url: node.url, active };
    if (graphTab) {
      opts.windowId = graphTab.windowId;
      opts.index = graphTab.index + 1;
    }
    const tab = await chrome.tabs.create(opts);
    st.pendingOpen[tab.id] = id;
    await save(st, { nodes: false });
    return tab.id;
  });
}

async function clearHistory() {
  await serial(async () => {
    const st = await load();
    st.nodes = {};
    st.groups = {};
    st.ignored = [];
    st.tabCurrent = {};
    st.tabStack = {};
    st.pendingOpen = {};
    st.openerNode = {};
    await save(st);
    await ThumbDB.clear();
  });
}

// ---- 過去の履歴の読み込み ----

const IMPORT_LIMIT = 2000; // 1回に読み込む訪問の上限(多すぎると履歴ページが重くなる)
const ROOT_TRANSITIONS = new Set(['typed', 'auto_bookmark', 'generated', 'keyword', 'keyword_generated', 'start_page', 'auto_toplevel']);

async function collectVisits(startTime) {
  const items = await chrome.history.search({ text: '', startTime, maxResults: 100000 });
  const pages = items.filter((it) => isWeb(it.url) && !it.url.startsWith(GRAPH_URL));
  const visits = [];
  for (let i = 0; i < pages.length; i += 25) {
    const chunk = pages.slice(i, i + 25);
    const lists = await Promise.all(chunk.map((it) => chrome.history.getVisits({ url: it.url }).catch(() => [])));
    lists.forEach((list, k) => {
      for (const v of list) {
        if (v.visitTime < startTime || v.transition === 'reload') continue;
        if (v.isLocal === false) continue; // 他の端末から同期された訪問は除く
        visits.push({ id: String(v.visitId), ref: String(v.referringVisitId || 0), time: v.visitTime, transition: v.transition, url: chunk[k].url, title: chunk[k].title || '' });
      }
    });
  }
  visits.sort((a, b) => a.time - b.time);
  return visits;
}

async function importHistory(days) {
  const startTime = Date.now() - Math.max(1, Math.min(90, Number(days) || 1)) * 86400e3;
  const all = await collectVisits(startTime);
  const visits = all.slice(-IMPORT_LIMIT); // 多いときは新しい方から
  return serial(async () => {
    const st = await load();
    // すでにあるカード: 読み込み済みの訪問と、拡張が記録した同じページ・ほぼ同じ時刻の訪問
    const byVisit = new Map();
    const liveByUrl = new Map();
    for (const n of Object.values(st.nodes)) {
      if (n.visitId) byVisit.set(n.visitId, n.id);
      else {
        const key = stripHash(n.url);
        if (!liveByUrl.has(key)) liveByUrl.set(key, []);
        liveByUrl.get(key).push(n);
      }
    }
    const ignoredVisits = new Set();
    const ignoredLive = new Map();
    for (const x of st.ignored || []) {
      if (!x.startsWith('u:')) ignoredVisits.add(x);
      else {
        const bar = x.indexOf('|');
        const key = stripHash(x.slice(bar + 1));
        if (!ignoredLive.has(key)) ignoredLive.set(key, []);
        ignoredLive.get(key).push(Number(x.slice(2, bar)));
      }
    }
    let added = 0;
    let existing = 0;
    for (const v of visits) {
      const deletedLive = (ignoredLive.get(stripHash(v.url)) || []).some((t) => Math.abs(t - v.time) < 10000);
      if (ignoredVisits.has(v.id) || deletedLive) continue;
      if (byVisit.has(v.id)) {
        existing++;
        continue;
      }
      const live = (liveByUrl.get(stripHash(v.url)) || []).find((n) => Math.abs(n.time - v.time) < 10000);
      if (live) {
        // 拡張を入れる前のページから来ていたなら、そのカードにつなぐ
        const ref = byVisit.get(v.ref);
        if (!live.parentId && ref && ref !== live.id && !ROOT_TRANSITIONS.has(v.transition)) live.parentId = ref;
        byVisit.set(v.id, live.id);
        existing++;
        continue;
      }
      let parentId = null;
      if (!ROOT_TRANSITIONS.has(v.transition) && v.ref !== '0') parentId = byVisit.get(v.ref) || null;
      const id = 'n' + (++st.seq);
      st.nodes[id] = { id, url: v.url, title: v.title, parentId, tabId: null, time: v.time, visitId: v.id, imported: true };
      byVisit.set(v.id, id);
      added++;
    }
    await save(st);
    return { added, existing, total: all.length, limited: all.length > visits.length };
  });
}

// 履歴ページからの編集(カードの削除とグループ)
function edit(fn) {
  return serial(async () => {
    const st = await load();
    const removed = fn(st) || [];
    await save(st);
    for (const id of Array.isArray(removed) ? removed : []) await ThumbDB.delete(id).catch(() => {});
  });
}

chrome.action.onClicked.addListener(() => showGraph(null));

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const reply = (p) => {
    p.then(sendResponse, (e) => {
      console.warn('[history-web]', e);
      sendResponse(null);
    });
    return true;
  };
  switch (msg && msg.type) {
    case 'capture':
      return reply(handleCapture(sender, !!msg.withContext, msg.store !== false));
    case 'showGraph':
      return reply(showGraph(sender.tab));
    case 'openNode':
      return reply(openNode(msg.id, sender.tab, msg.active !== false));
    case 'focusTab':
      return reply(chrome.tabs.get(msg.tabId).then(focusTab));
    case 'clearHistory':
      return reply(clearHistory());
    case 'importHistory':
      return reply(importHistory(msg.days));
    case 'deleteNode':
      return reply(edit((st) => HistoryModel.deleteNode(st, msg.id)));
    case 'setGroup':
      return reply(edit((st) => { HistoryModel.setGroup(st, msg.ids || [], msg.target); }));
    case 'updateGroup':
      return reply(edit((st) => { HistoryModel.updateGroup(st, msg.id, msg.patch || {}); }));
    case 'deleteGroup':
      return reply(edit((st) => { HistoryModel.deleteGroup(st, msg.id); }));
  }
  return false;
});
