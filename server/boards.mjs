// Board-level features that need the server's authority: locked boards
// (contents are withheld until unlocked) and read-only public links.
// Everything is per account: `userId` is the signed-in user (or, for a public
// link, the board's owner).
//
// One 6-digit PIN per account locks any number of boards. Boards locked before
// PINs existed keep their own password. Unlocking hands this browser a signed
// cookie that runs out by itself a few minutes after the last activity.
import crypto from 'node:crypto';
import { cookieOf, rateLimiter } from './accounts.mjs';

const UNLOCK_COOKIE = 'cn_unlocked';
// The app locks after 5 minutes without activity; it reports activity at most
// once a minute, so the server allows a little longer before it locks too.
const UNLOCK_MS = 7 * 60_000;
// What the server adds to a locked board for the app; never stored.
const FLAGS = ['protected', 'unlocked', 'lock'];

const fail = (status, error) => ({ status, body: { error } });
const FILE_RE = /\/files\/([0-9a-f]{16,64}(?:\.[a-z0-9]{1,8})?)/g;

// null when the PIN is fine, otherwise what's wrong with it.
function pinProblem(pin) {
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) return 'Use 6 digits for the PIN.';
  const steps = new Set([...pin].slice(1).map((d, i) => Number(d) - Number(pin[i])));
  return steps.size === 1 && [0, 1, -1].includes([...steps][0]) ? 'That PIN is too easy to guess.' : null;
}

export function createBoards({ store, secret, unlockMs = UNLOCK_MS }) {
  const wrongCodes = rateLimiter(5, 15 * 60 * 1000); // per account
  const hashCode = (code, salt) => crypto.scryptSync(String(code), salt, 32).toString('hex');
  const newHash = (code) => {
    const salt = crypto.randomBytes(16).toString('hex');
    return [salt, hashCode(code, salt)];
  };
  const matches = (stored, code) => {
    const a = Buffer.from(hashCode(code, stored.salt), 'hex');
    const b = Buffer.from(stored.hash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const isPin = (lock) => !lock.hash;

  // ----- the unlock cookie: "<key>.<expires>.<signature>" for the PIN (key "pin")
  // and for each board with its own password (key = board id).
  const sign = (userId, key, exp, hash) => crypto.createHmac('sha256', secret).update(JSON.stringify([userId, key, exp, hash])).digest('base64url');
  const hashOf = (userId, key, locks) => (key === 'pin' ? store.lockPin(userId)?.hash : locks.get(key)?.hash);

  function openKeys(req, userId, locks) {
    const keys = new Set();
    let raw = '';
    try {
      raw = decodeURIComponent(cookieOf(req, UNLOCK_COOKIE));
    } catch {}
    for (const entry of raw.slice(0, 8000).split(',')) {
      const m = /^([\w-]+)\.(\d{1,16})\.([\w-]{43})$/.exec(entry);
      if (!m || Number(m[2]) <= Date.now()) continue;
      const hash = hashOf(userId, m[1], locks);
      if (hash && crypto.timingSafeEqual(Buffer.from(m[3]), Buffer.from(sign(userId, m[1], Number(m[2]), hash)))) keys.add(m[1]);
    }
    return keys;
  }

  function unlockCookie(req, userId, keys) {
    const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '';
    const attrs = `Path=/; HttpOnly; SameSite=Lax${secure}`;
    const locks = store.locks(userId);
    const exp = Date.now() + unlockMs;
    const value = [...keys].filter((k) => hashOf(userId, k, locks)).map((k) => `${k}.${exp}.${sign(userId, k, exp, hashOf(userId, k, locks))}`).join(',');
    // No Max-Age: boards also lock again when the browser closes.
    return { 'set-cookie': value ? `${UNLOCK_COOKIE}=${encodeURIComponent(value)}; ${attrs}` : `${UNLOCK_COOKIE}=; Max-Age=0; ${attrs}` };
  }

  // Everything below a set of boards (sub-boards included).
  const descendants = (elements, roots) => {
    const byParent = new Map();
    for (const el of elements) {
      if (!byParent.has(el.parentId)) byParent.set(el.parentId, []);
      byParent.get(el.parentId).push(el);
    }
    const out = new Set();
    const queue = [...roots];
    while (queue.length) {
      const id = queue.pop();
      for (const child of byParent.get(id) || []) {
        if (out.has(child.id)) continue;
        out.add(child.id);
        queue.push(child.id);
      }
    }
    return out;
  };

  // What this request may see. `closed`: locked boards it hasn't unlocked; `hidden`: everything inside them.
  function access(req, userId, elements) {
    const locks = store.locks(userId);
    if (!locks.size) return { locks, closed: new Set(), hidden: new Set(), open: new Set() };
    const keys = openKeys(req, userId, locks);
    const open = new Set([...locks].filter(([id, lock]) => keys.has(isPin(lock) ? 'pin' : id)).map(([id]) => id));
    const closed = new Set([...locks.keys()].filter((id) => !open.has(id)));
    return { locks, open, closed, hidden: closed.size ? descendants(elements ?? store.all(userId), closed) : new Set() };
  }

  // Locked means nothing goes in or out: no changing or deleting what's inside,
  // no adding to it, and no deleting the board itself. (Its card can still be
  // moved, renamed or put in the Trash.)
  const mayPut = ({ closed, hidden }, el) => !hidden.has(el?.id) && !hidden.has(el?.parentId) && !closed.has(el?.parentId);
  const mayDelete = ({ closed, hidden }, id) => !hidden.has(id) && !closed.has(id);

  // Checks a PIN or password, counting the wrong ones. Returns a failed reply, or null.
  function checkCode(userId, stored, code) {
    if (wrongCodes.blocked(userId)) return fail(429, 'Too many attempts. Try again in 15 minutes.');
    if (stored && typeof code === 'string' && code.length <= 200 && matches(stored, code)) {
      wrongCodes.reset(userId);
      return null;
    }
    wrongCodes.hit(userId);
    return fail(401, 'That code is incorrect.');
  }
  const codeOf = (userId, lock) => (isPin(lock) ? store.lockPin(userId) : lock);

  const fileNames = (elements) => {
    const names = new Set();
    for (const el of elements) for (const m of JSON.stringify(el).matchAll(FILE_RE)) names.add(m[1]);
    return names;
  };
  const lockedFiles = new Map(); // userId → the last answer, until something is saved or (un)locked

  let filesCache = { version: -1, files: new Set() };

  return {
    // The elements this request may see, with locked boards marked.
    visible(req, userId) {
      const elements = store.all(userId);
      const { locks, open, hidden } = access(req, userId, elements);
      return elements
        .filter((el) => !hidden.has(el.id))
        .map((el) => {
          if (el.type !== 'board') return el;
          const content = { ...el.content };
          for (const f of FLAGS) delete content[f];
          const lock = locks.get(el.id);
          return { ...el, content: lock ? { ...content, protected: true, unlocked: open.has(el.id), lock: isPin(lock) ? 'pin' : 'password' } : content };
        });
    },

    hasPin: (userId) => !!store.lockPin(userId),
    lockedCount: (req, userId) => access(req, userId, []).closed.size,

    // Splits changes into the ones this request may make and the ids it may not touch.
    permitted(req, userId, ops) {
      const a = access(req, userId);
      if (!a.closed.size) return { ops, refused: [] };
      const ok = (op) => (op?.op === 'put' ? mayPut(a, op.el) : op?.op === 'del' ? mayDelete(a, op.id) : true);
      return { ops: ops.filter(ok), refused: ops.filter((op) => !ok(op)).map((op) => op.el?.id ?? op.id) };
    },

    // How an uploaded file may be served: 'blocked' when only locked boards use it,
    // 'sensitive' when a locked board uses it but this request may see it.
    fileAccess(req, userId, name) {
      const locks = store.locks(userId);
      if (!locks.size) return 'ok';
      const { closed } = access(req, userId, []);
      const key = [...closed].sort().join();
      let cached = lockedFiles.get(userId);
      if (cached?.version !== store.version || cached.key !== key) {
        const elements = store.all(userId);
        const hidden = descendants(elements, closed);
        const inside = descendants(elements, locks.keys());
        cached = {
          version: store.version,
          key,
          hidden: fileNames(elements.filter((el) => hidden.has(el.id))),
          seen: fileNames(elements.filter((el) => !hidden.has(el.id))),
          inside: fileNames(elements.filter((el) => inside.has(el.id))),
        };
        lockedFiles.set(userId, cached);
      }
      if (cached.hidden.has(name) && !cached.seen.has(name)) return 'blocked';
      return cached.inside.has(name) ? 'sensitive' : 'ok';
    },

    // The locked board a card is in, if any (for phone notifications, which nobody unlocked).
    lockAround(userId, parentId) {
      const locks = store.locks(userId);
      if (!locks.size) return null;
      const seen = new Set();
      for (let id = parentId; id && !seen.has(id); ) {
        seen.add(id);
        const el = store.element(userId, id);
        if (locks.has(id)) return el ?? { id };
        id = el?.parentId;
      }
      return null;
    },

    // POST /api/board-lock { id, pin?, keepOpen? } — lock a board with the account's PIN;
    // the first lock also sets that PIN. Everything locks right away unless keepOpen.
    lock(req, userId, { id, pin, keepOpen } = {}) {
      const board = typeof id === 'string' && id !== 'root' ? store.element(userId, id) : null;
      if (board?.type !== 'board') return fail(404, 'This board does not exist');
      const a = access(req, userId);
      if (a.hidden.has(id) || a.closed.has(id)) return fail(403, 'Unlock the board first');
      if (!store.lockPin(userId)) {
        const problem = pinProblem(pin);
        if (problem) return fail(400, problem);
        store.setLockPin(userId, ...newHash(pin));
      }
      store.setLock(userId, id, '', '');
      const keys = keepOpen === true ? openKeys(req, userId, store.locks(userId)) : new Set();
      // Pictures seen before locking may still sit in the browser's cache.
      return { status: 200, body: { ok: true }, headers: { ...unlockCookie(req, userId, keys), 'clear-site-data': '"cache"' } };
    },

    // POST /api/board-unlock { id, code } — the PIN opens every board locked with it.
    unlock(req, userId, { id, code } = {}) {
      const locks = store.locks(userId);
      const lock = locks.get(id);
      if (!lock) return fail(404, 'This board is not locked');
      const wrong = checkCode(userId, codeOf(userId, lock), code);
      if (wrong) return wrong;
      const keys = openKeys(req, userId, locks).add(isPin(lock) ? 'pin' : id);
      return { status: 200, body: { ok: true }, headers: unlockCookie(req, userId, keys) };
    },

    // POST /api/board-unlock-remove { id, code } — the board is no longer locked.
    removeLock(req, userId, { id, code } = {}) {
      const a = access(req, userId);
      const lock = a.locks.get(id);
      if (!lock) return { status: 200, body: { ok: true } };
      if (a.hidden.has(id)) return fail(403, 'Unlock the board first');
      const wrong = checkCode(userId, codeOf(userId, lock), code);
      if (wrong) return wrong;
      store.removeLock(userId, id);
      return { status: 200, body: { ok: true } };
    },

    // POST /api/boards-lock — lock everything again in this browser.
    lockNow: (req, userId) => ({ status: 200, body: { ok: true }, headers: unlockCookie(req, userId, new Set()) }),

    // POST /api/boards-touch — someone is still working here: stay unlocked.
    touch(req, userId) {
      const keys = openKeys(req, userId, store.locks(userId));
      return { status: 200, body: { ok: true, unlocked: keys.size > 0 }, headers: unlockCookie(req, userId, keys) };
    },

    checkPin: (userId, code) => checkCode(userId, store.lockPin(userId), code),

    // POST /api/lock-pin { current, next }
    changePin(req, userId, { current, next } = {}) {
      const problem = pinProblem(next);
      if (problem) return fail(400, problem);
      const stored = store.lockPin(userId);
      if (!stored) return fail(404, 'There is no PIN yet');
      const wrong = checkCode(userId, stored, current);
      if (wrong) return wrong;
      const keys = openKeys(req, userId, store.locks(userId));
      store.setLockPin(userId, ...newHash(next));
      return { status: 200, body: { ok: true }, headers: unlockCookie(req, userId, keys) };
    },

    // POST /api/lock-pin-reset { password, pin, id? } — forgot it. The caller has checked the
    // account password. A board that had its own password moves to the PIN.
    checkNewPin: (pin) => {
      const problem = pinProblem(pin);
      return problem && fail(400, problem);
    },
    resetPin(req, userId, { pin, id } = {}) {
      const keys = openKeys(req, userId, store.locks(userId)).add('pin');
      store.setLockPin(userId, ...newHash(pin));
      if (typeof id === 'string' && store.locks(userId).has(id)) store.setLock(userId, id, '', '');
      return { status: 200, body: { ok: true }, headers: unlockCookie(req, userId, keys) };
    },

    // GET /api/public/:token — a published board, read-only, without signing in.
    published(token) {
      const owner = token ? store.publisherOf(token) : null;
      if (owner === null) return null;
      const all = store.all(owner);
      const board = all.find((el) => el.type === 'board' && el.section !== 'trash' && el.content?.publicToken === token);
      if (!board) return null;
      const locks = store.locks(owner);
      const lockedInside = [...locks.keys()];
      const hidden = descendants(all, lockedInside);
      const inside = descendants(all, [board.id]);
      const elements = all.filter((el) => (el.id === board.id || inside.has(el.id)) && !hidden.has(el.id) && el.section === 'canvas' && el.type !== 'label');
      return { board: board.id, elements };
    },

    // Uploaded files referenced by published boards may be fetched without signing in.
    // Recomputed only after something was saved.
    publishedFiles() {
      if (filesCache.version === store.version) return filesCache.files;
      const files = new Set();
      for (const owner of store.publishers()) {
        for (const el of store.all(owner)) {
          if (el.type !== 'board' || !el.content?.publicToken || el.section === 'trash') continue;
          const pub = this.published(el.content.publicToken);
          for (const item of pub?.elements || []) {
            for (const src of [item.content?.src, item.content?.background, item.content?.iconImage, item.content?.image]) {
              if (typeof src === 'string' && src.startsWith('/files/')) files.add(src);
            }
          }
        }
      }
      filesCache = { version: store.version, files };
      return files;
    },
  };
}
