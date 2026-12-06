// Tiny IndexedDB wrapper shared by the service worker and the viewer page.
// Captured frames are stored as Blobs here so the hand-off survives the
// service worker being suspended and isn't limited by message-size caps.

const DB_NAME = 'scrollshot';
const STORE = 'jobs';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const store = t.objectStore(STORE);
      let result;
      Promise.resolve(fn(store)).then((r) => { result = r; });
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

const reqP = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

export const putJob = (id, job) => tx('readwrite', (s) => reqP(s.put(job, id)));
export const getJob = (id) => tx('readonly', (s) => reqP(s.get(id)));
export const deleteJob = (id) => tx('readwrite', (s) => reqP(s.delete(id)));

/** Keep only the `keep` most recent jobs so old captures don't pile up on disk. */
export async function pruneJobs(keep = 3) {
  await tx('readwrite', async (s) => {
    // Issue both requests up front so the transaction never sits idle.
    const [keys, jobs] = await Promise.all([reqP(s.getAllKeys()), reqP(s.getAll())]);
    const order = keys
      .map((k, i) => ({ k, created: jobs[i]?.created ?? 0 }))
      .sort((a, b) => b.created - a.created);
    for (const { k } of order.slice(keep)) s.delete(k);
  });
}
