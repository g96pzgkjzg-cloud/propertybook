// Thin promise wrapper over IndexedDB. Everything stays on the device.
//   records : every property, room, appliance, utility ... as {id,type,propertyId,parentId,data}
//   photos  : photo/file metadata + small thumbnail blob
//   blobs   : the full-size image or PDF, keyed by the photo id
//   meta    : small key/value settings (last backup time, ...)
let dbp;

function open() {
  return (dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('propertybook', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('records', { keyPath: 'id' });
      d.createObjectStore('photos', { keyPath: 'id' });
      d.createObjectStore('blobs', { keyPath: 'id' });
      d.createObjectStore('meta', { keyPath: 'key' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

const req = (r) =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

async function write(stores, fn) {
  const d = await open();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, 'readwrite');
    t.oncomplete = () => resolve();
    t.onerror = t.onabort = () => reject(t.error);
    fn(t);
  });
}

export const db = {
  all: async (s) => req((await open()).transaction(s).objectStore(s).getAll()),
  get: async (s, k) => req((await open()).transaction(s).objectStore(s).get(k)),
  put: (s, v) => write([s], (t) => t.objectStore(s).put(v)),
  putMany: (s, list) => write([s], (t) => list.forEach((v) => t.objectStore(s).put(v))),
  del: (s, k) => write([s], (t) => t.objectStore(s).delete(k)),
  clearAll: () =>
    write(['records', 'photos', 'blobs', 'meta'], (t) =>
      ['records', 'photos', 'blobs', 'meta'].forEach((s) => t.objectStore(s).clear())
    ),
};
