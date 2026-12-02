// サムネイル(JPEG の data URL)をノード ID ごとに保存する IndexedDB。
// background.js と graph.js の両方から使う。
const ThumbDB = (() => {
  let opening = null;

  function open() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const req = indexedDB.open('history-web', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('thumbs');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => { opening = null; reject(req.error); };
      });
    }
    return opening;
  }

  async function run(mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('thumbs', mode);
      const req = fn(tx.objectStore('thumbs'));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  return {
    get: (id) => run('readonly', (s) => s.get(id)),
    put: (id, dataUrl) => run('readwrite', (s) => s.put(dataUrl, id)),
    delete: (id) => run('readwrite', (s) => s.delete(id)),
    clear: () => run('readwrite', (s) => s.clear()),
    async getAll() {
      const db = await open();
      return new Promise((resolve, reject) => {
        const out = new Map();
        const tx = db.transaction('thumbs', 'readonly');
        const req = tx.objectStore('thumbs').openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (cur) { out.set(cur.key, cur.value); cur.continue(); }
        };
        tx.oncomplete = () => resolve(out);
        tx.onerror = () => reject(tx.error);
      });
    },
  };
})();
