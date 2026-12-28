/**
 * Posts being written, kept on this device in IndexedDB so that iOS closing the app doesn't
 * lose them. Files are stored apart from the rest, so typing doesn't rewrite the photos.
 *
 * Best effort: with no storage, or none left, everything here quietly does nothing and the
 * post lives only as long as the page.
 */

/** A post's id on the server, or "new" for one the server hasn't heard of. */
export type DraftKey = number | "new";

export type LocalItem = { id: string; sort_order?: number };

export type LocalDraft = {
  body: string;
  isPrivate: boolean;
  /** Picked files that haven't been uploaded. Their bytes are in `files`, by id. */
  items: LocalItem[];
  key: DraftKey;
  postDate: string;
  removed: number[];
  tagged: number[];
  /** Whose it is. Devices get shared. */
  user: number;
};

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

let opening: Promise<IDBDatabase> | undefined;
function open() {
  opening ??= (async () => {
    const request = indexedDB.open("openbean", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("drafts", { keyPath: "key" });
      request.result.createObjectStore("files");
    };
    const db = await done(request);
    // iOS can drop the connection while the app is suspended; the next call reconnects.
    db.onclose = () => {
      opening = undefined;
    };
    return db;
  })();
  opening.catch(() => {
    opening = undefined;
  });
  return opening;
}

/** One transaction. Resolves to undefined if anything goes wrong. */
async function attempt<T>(
  mode: IDBTransactionMode,
  work: (drafts: IDBObjectStore, files: IDBObjectStore) => Promise<T>,
) {
  try {
    const tx = (await open()).transaction(["drafts", "files"], mode);
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    const [result] = await Promise.all([
      work(tx.objectStore("drafts"), tx.objectStore("files")),
      committed,
    ]);
    return result;
  } catch (err) {
    console.warn("Could not reach this device's drafts:", err);
    return undefined;
  }
}

/** `was` is the key it had until now. Replaced in one go, so its files are never orphaned. */
export const saveLocal = (draft: LocalDraft, was = draft.key) =>
  attempt("readwrite", async (drafts) => {
    if (was !== draft.key) drafts.delete(was);
    await done(drafts.put(draft));
  });

export const saveFile = (id: string, file: File) =>
  attempt("readwrite", (_, files) => done(files.put(file, id)));

export const dropFile = (id: string) => attempt("readwrite", (_, files) => done(files.delete(id)));

/** The draft with the files it still has. One whose file never got saved is left out. */
export const loadLocal = (key: DraftKey, user: number) =>
  attempt("readonly", async (drafts, files) => {
    const draft: LocalDraft | undefined = await done(drafts.get(key));
    if (draft?.user !== user) return undefined;
    const found = await Promise.all(
      draft.items.map(async (item) => ({
        ...item,
        file: (await done(files.get(item.id))) as File | undefined,
      })),
    );
    return {
      ...draft,
      items: found.flatMap(({ file, ...item }) => (file ? [{ ...item, file }] : [])),
    };
  });

export const localKeys = async (user: number) =>
  ((await attempt("readonly", (drafts) => done<LocalDraft[]>(drafts.getAll()))) ?? [])
    .filter((draft) => draft.user === user)
    .map((draft) => draft.key);

/** Drops a draft and the files it has. */
export const dropLocal = (key: DraftKey) =>
  attempt("readwrite", async (drafts, files) => {
    const draft: LocalDraft | undefined = await done(drafts.get(key));
    if (!draft) return;
    drafts.delete(key);
    for (const item of draft.items) files.delete(item.id);
  });

/** Drops files that no draft here mentions, nor `inUse`. */
export const sweepFiles = (inUse: string[]) =>
  attempt("readwrite", async (drafts, files) => {
    const [saved, ids] = await Promise.all([
      done<LocalDraft[]>(drafts.getAll()),
      done(files.getAllKeys()),
    ]);
    const known = new Set([
      ...inUse,
      ...saved.flatMap((draft) => draft.items.map((item) => item.id)),
    ]);
    for (const id of ids) if (!known.has(String(id))) files.delete(id);
  });

export const clearLocal = () =>
  attempt("readwrite", async (drafts, files) => {
    drafts.clear();
    files.clear();
  });
