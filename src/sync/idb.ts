// Minimal promise wrapper over IndexedDB — no library.
// One database per workspace with three stores:
//   entries : the local replica (every key the device knows about)
//   outbox  : local changes not yet acknowledged by the server
//   meta    : bookkeeping such as the last server sequence number seen

export type Store = 'entries' | 'outbox' | 'meta';

export class LocalDB {
  private db!: IDBDatabase;
  private queue: { store: Store; kind: 'put' | 'del'; key?: string; value?: unknown }[] = [];
  private flushing: Promise<void> | null = null;

  constructor(private name: string) {}

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('entries', { keyPath: 'key' });
        db.createObjectStore('outbox', { keyPath: 'key' });
        db.createObjectStore('meta');
      };
      req.onsuccess = () => {
        this.db = req.result;
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
  }

  all<T>(store: Store): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const req = this.db.transaction(store).objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result as T[]);
      req.onerror = () => reject(req.error);
    });
  }

  getMeta<T>(key: string): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const req = this.db.transaction('meta').objectStore('meta').get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  }

  /** Queue writes; they're committed together in one transaction per tick. */
  put(store: Store, value: unknown, key?: string) {
    this.queue.push({ store, kind: 'put', value, key });
    this.schedule();
  }

  del(store: Store, key: string) {
    this.queue.push({ store, kind: 'del', key });
    this.schedule();
  }

  private schedule() {
    if (this.flushing) return;
    this.flushing = Promise.resolve().then(() => this.flush());
  }

  flush(): Promise<void> {
    const batch = this.queue.splice(0);
    this.flushing = null;
    if (!batch.length) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['entries', 'outbox', 'meta'], 'readwrite');
      for (const w of batch) {
        const os = tx.objectStore(w.store);
        if (w.kind === 'put') w.store === 'meta' ? os.put(w.value, w.key) : os.put(w.value);
        else os.delete(w.key!);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  clear(): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['entries', 'outbox', 'meta'], 'readwrite');
      tx.objectStore('entries').clear();
      tx.objectStore('outbox').clear();
      tx.objectStore('meta').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}
