// 履歴データの編集(カードの削除とグループ)。background.js と、見本表示の graph.js で共用する。
// st は { nodes, groups, tabCurrent, tabStack, pendingOpen, openerNode } を持つ。
const HistoryModel = (() => {
  const COLORS = ['#7aa2ff', '#5cc8a8', '#f0a35e', '#d97bd0', '#e4d36a', '#ef7a7a', '#8fd16a', '#68c3e8'];

  function rootOf(st, id) {
    let n = st.nodes[id];
    const seen = new Set();
    while (n && n.parentId && st.nodes[n.parentId] && !seen.has(n.id)) {
      seen.add(n.id);
      n = st.nodes[n.parentId];
    }
    return n ? n.id : null;
  }

  // カードを1枚消す。子は消したカードの親につなぎ直す(親がなければ新しい木の始まりになり、グループは引き継ぐ)
  function deleteNode(st, id) {
    const node = st.nodes[id];
    if (!node) return [];
    const parent = node.parentId && st.nodes[node.parentId] ? node.parentId : null;
    const groupId = parent ? null : node.groupId || null;
    for (const n of Object.values(st.nodes)) {
      if (n.parentId !== id) continue;
      n.parentId = parent;
      if (!parent) {
        if (groupId) n.groupId = groupId;
        else delete n.groupId;
      }
    }
    delete st.nodes[id];
    // 過去の履歴を読み込み直したときに、消したカードが戻ってこないよう覚えておく
    st.ignored = st.ignored || [];
    st.ignored.push(node.visitId ? node.visitId : 'u:' + node.time + '|' + node.url);
    if (st.ignored.length > 20000) st.ignored = st.ignored.slice(-20000);
    for (const t of Object.keys(st.tabCurrent || {})) if (st.tabCurrent[t] === id) delete st.tabCurrent[t];
    for (const t of Object.keys(st.tabStack || {})) st.tabStack[t] = st.tabStack[t].filter((x) => x !== id);
    for (const t of Object.keys(st.pendingOpen || {})) if (st.pendingOpen[t] === id) delete st.pendingOpen[t];
    for (const t of Object.keys(st.openerNode || {})) if (st.openerNode[t] === id) delete st.openerNode[t];
    return [id];
  }

  // 選んだカードを含む木ごと、グループに入れる。target: グループ ID / null(グループから外す)/ { name }(新しいグループ)
  function setGroup(st, ids, target) {
    st.groups = st.groups || {};
    let gid = null;
    if (target && typeof target === 'object') {
      const used = Object.keys(st.groups).length;
      gid = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      st.groups[gid] = {
        id: gid,
        name: (target.name || '').trim() || 'グループ ' + (used + 1),
        color: COLORS[used % COLORS.length],
        collapsed: false,
        time: Date.now(),
      };
    } else if (typeof target === 'string' && st.groups[target]) {
      gid = target;
    }
    for (const id of ids) {
      const r = st.nodes[rootOf(st, id)];
      if (!r) continue;
      if (gid) r.groupId = gid;
      else delete r.groupId;
    }
    return gid;
  }

  function updateGroup(st, id, patch) {
    const g = st.groups && st.groups[id];
    if (!g) return;
    if (typeof patch.name === 'string' && patch.name.trim()) g.name = patch.name.trim();
    if (typeof patch.collapsed === 'boolean') g.collapsed = patch.collapsed;
  }

  // グループを解除する(中のページは消さない)
  function deleteGroup(st, id) {
    if (!st.groups || !st.groups[id]) return;
    delete st.groups[id];
    for (const n of Object.values(st.nodes)) if (n.groupId === id) delete n.groupId;
  }

  return { rootOf, deleteNode, setGroup, updateGroup, deleteGroup };
})();
