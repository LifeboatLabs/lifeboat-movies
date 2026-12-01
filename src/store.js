/* Lifeboat Movies: keeps your movie and its files in this browser (IndexedDB), so closing the
   page doesn't lose your work. Nothing is sent anywhere. */
(function (root) {
  'use strict';

  const store = {};
  const NAME = 'lifeboat-movies';
  let opening = null;

  function req(r) {
    return new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }

  function done(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('aborted'));
    });
  }

  store.open = function () {
    if (!opening) {
      opening = new Promise((resolve) => {
        if (typeof indexedDB === 'undefined') return resolve(null);
        let r;
        try {
          r = indexedDB.open(NAME, 1);
        } catch (e) {
          return resolve(null);
        }
        r.onupgradeneeded = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => resolve(null);
        r.onblocked = () => resolve(null);
      });
    }
    return opening;
  };

  store.saveFile = async function (id, blob, thumb) {
    const db = await store.open();
    if (!db) return false;
    const tx = db.transaction('files', 'readwrite');
    tx.objectStore('files').put({ id, blob, thumb: thumb || null });
    await done(tx);
    return true;
  };

  store.deleteFile = async function (id) {
    const db = await store.open();
    if (!db) return;
    const tx = db.transaction('files', 'readwrite');
    tx.objectStore('files').delete(id);
    await done(tx);
  };

  store.saveProject = async function (json) {
    const db = await store.open();
    if (!db) return false;
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put(json, 'project');
    await done(tx);
    return true;
  };

  store.load = async function () {
    const db = await store.open();
    if (!db) return null;
    const tx = db.transaction(['meta', 'files'], 'readonly');
    const project = await req(tx.objectStore('meta').get('project'));
    const files = await req(tx.objectStore('files').getAll());
    return { project: project || null, files: files || [] };
  };

  store.clear = async function () {
    const db = await store.open();
    if (!db) return;
    const tx = db.transaction(['meta', 'files'], 'readwrite');
    tx.objectStore('meta').clear();
    tx.objectStore('files').clear();
    await done(tx);
  };

  // Ask the browser not to clear our files when the disk gets full.
  store.persist = async function () {
    try {
      if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
    } catch (e) { /* not supported */ }
    return false;
  };

  root.LM = Object.assign(root.LM || {}, { store });
})(typeof globalThis !== 'undefined' ? globalThis : this);
