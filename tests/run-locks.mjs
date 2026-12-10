// Locked boards: one 6-digit PIN per account. Checks the way in (lock screen,
// wrong codes, forgotten PIN), locking again (button, idle timer, other tabs),
// that nothing inside leaks or can be changed while locked, and that no edit
// is lost when a board locks.
//   node tests/run-locks.mjs [check ids]      (ports 5221, 5222)
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createSuite, rand, assert, wait, PNG } from './harness.mjs';

const suite = await createSuite('locks');
const { check, shot, fact } = suite;
// Stands in for ntfy, to see what phones would be told.
const sent = [];
const ntfy = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d)).on('end', () => (sent.push(JSON.parse(body)), res.end('{}')));
});
await new Promise((r) => ntfy.listen(5222, '127.0.0.1', r));
const S = await suite.startServer('main', 5221, { CANVASNOTES_NTFY_URL: 'http://127.0.0.1:5222', CANVASNOTES_REMINDER_TICK_MS: '500' });
const B = S.base;
const PIN = '402817';
const PASS = 'owner-password';
const p = await suite.newPage({ viewport: { width: 1300, height: 820 } });
await p.clock.install();
await suite.signup(p, B, `locks-${rand()}@example.com`, PASS);

const el = (id, type, parentId, content, extra = {}) => ({ op: 'put', el: { id, type, parentId, section: 'canvas', x: 100, y: 100, z: 1, w: 220, columnId: null, createdAt: 1, updatedAt: 1, content, ...extra } });
const post = (url, data, ctx = p) => ctx.request.post(`${B}${url}`, { data });
const ops = (list) => post('/api/ops', { ops: list });
const all = async (ctx = p) => (await (await ctx.request.get(`${B}/api/state`)).json()).elements;
const text = async () => JSON.stringify(await all());
const db = () => new DatabaseSync(path.join(S.dir, 'canvasnotes.db'));
const stored = (id) => {
  const d = db();
  const row = d.prepare('SELECT data FROM elements WHERE id = ?').get(id);
  d.close();
  return row ? JSON.parse(row.data) : null;
};
const upload = async () => (await (await p.request.post(`${B}/api/upload?name=secret.png`, { data: Buffer.concat([PNG, crypto.randomBytes(8)]), headers: { 'content-type': 'image/png' } })).json()).url;
const lockedScreen = (page = p) => page.waitForSelector('.lock-screen');
const enter = async (code, page = p) => {
  await page.locator('.lock-screen .pin-input').first().fill(code);
};
const menu = async (id, item) => {
  await p.click(`[data-el="${id}"]`, { button: 'right', position: { x: 8, y: 8 } });
  await p.locator('.menu button', { hasText: item }).first().click();
};
const unlockAll = async () => {
  if ((await all()).some((e) => e.content.protected && !e.content.unlocked)) await post('/api/board-unlock', { id: 'vault', code: PIN });
};
const open = async (hash = '#/') => {
  await p.goto(`${B}/${hash}`);
  await p.reload();
  await p.waitForSelector('.canvas');
  await wait(300);
};

const [pic, shared] = [await upload(), await upload()];
await ops([
  el('vault', 'board', 'root', { title: 'Vault' }, { w: 120 }),
  el('diary', 'board', 'root', { title: 'Diary' }, { x: 300, w: 120 }),
  el('open', 'board', 'root', { title: 'Open board' }, { x: 500, w: 120 }),
  el('v1', 'note', 'vault', { html: '<p>VAULT-SECRET</p>' }),
  el('pic', 'image', 'vault', { src: pic }, { y: 300 }),
  el('pic2', 'image', 'vault', { src: shared }, { y: 500 }),
  el('pic3', 'image', 'open', { src: shared }, { y: 300 }),
  el('inner', 'board', 'vault', { title: 'Inner' }, { x: 420, w: 120 }),
  el('i1', 'note', 'inner', { html: '<p>INNER-SECRET</p>' }),
  el('d1', 'note', 'diary', { html: '<p>DIARY-SECRET</p>' }),
  el('o1', 'note', 'open', { html: '<p>plain note</p>' }),
]);

await check('LK1', 'First lock asks for a PIN (6 digits, twice, not an easy one); the board closes at once', async () => {
  await open();
  assert((await p.$('.lock-now-btn')) === null, 'Lock now shown with nothing locked');
  await menu('vault', 'Lock Board');
  const pins = p.locator('.dialog .pin-input');
  await pins.nth(0).fill('123456');
  await pins.nth(1).fill('123456');
  await p.click('.dialog .primary');
  await p.waitForSelector('.dialog .error-text');
  assert((await p.textContent('.dialog .error-text')).includes('too easy'), 'easy PIN accepted');
  await pins.nth(0).fill(PIN);
  await pins.nth(1).fill('402818');
  await p.click('.dialog .primary');
  await wait(100);
  assert((await p.textContent('.dialog .error-text')).includes("don't match"), 'mismatch not caught');
  await pins.nth(1).fill(PIN);
  await shot(p, 'choosing a PIN');
  await p.click('.dialog .primary');
  await p.waitForSelector('.dialog', { state: 'detached' });
  await wait(300);
  assert((await p.textContent('[data-el="vault"]')).includes('Locked'), 'card does not say locked');
  assert(!/VAULT-SECRET|INNER-SECRET/.test(await text()), 'contents still served');
  await shot(p, 'the card on Home');
});

await check('LK2', 'The lock screen: a wrong PIN says so, the right one opens it without pressing anything', async () => {
  await p.dblclick('[data-el="vault"]');
  await lockedScreen();
  await wait(150);
  assert(await p.evaluate(() => document.activeElement?.classList.contains('pin-input')), 'PIN not focused');
  await p.keyboard.type('999111');
  await p.waitForSelector('.lock-screen .error-text');
  assert((await p.inputValue('.lock-screen .pin-input')) === '', 'boxes not cleared');
  await shot(p, 'lock screen after a wrong PIN');
  await p.keyboard.type(PIN);
  await p.waitForSelector('[data-el="v1"]');
  assert(await p.$('.lock-now-btn'), 'no Lock now button while open');
  await shot(p, 'unlocked');
});

await check('LK3', 'A second board locks without asking again; the same PIN opens both', async () => {
  await open();
  await menu('diary', 'Lock Board');
  await p.waitForFunction(() => document.querySelector('[data-el="diary"]')?.textContent.includes('Locked'));
  assert((await p.$('.dialog')) === null, 'asked for a PIN again');
  assert(!/DIARY-SECRET|VAULT-SECRET/.test(await text()), 'not both locked');
  await p.dblclick('[data-el="diary"]');
  await lockedScreen();
  await enter(PIN);
  await p.waitForSelector('[data-el="d1"]');
  assert(/VAULT-SECRET/.test(await text()), 'the PIN opened only one');
});

await check('LK4', 'Lock now (button and Ctrl Shift L) locks every pane, saves typing first, and returns to the same board', async () => {
  await open('#/b/inner');
  await p.click('.split-btn');
  await p.waitForSelector('.pane:nth-of-type(2) [data-el="diary"]');
  await p.dblclick('.pane:nth-of-type(2) [data-el="diary"]');
  await p.waitForSelector('.pane:nth-of-type(2) [data-el="d1"]');
  await p.dblclick('.pane:nth-of-type(2) [data-el="d1"]');
  await p.keyboard.press('Control+End');
  await p.keyboard.type(' typed just before');
  await p.click('.lock-now-btn');
  await p.waitForFunction(() => document.querySelectorAll('.lock-screen').length === 2);
  assert(!/SECRET/.test(await p.content()), 'contents still in the page');
  assert(stored('d1').content.html.includes('typed just before'), 'typing lost');
  await shot(p, 'both panes locked');
  await enter(PIN);
  await p.waitForSelector('.pane:nth-of-type(1) [data-el="i1"]');
  await p.waitForSelector('.pane:nth-of-type(2) [data-el="d1"]');
  await p.click('.pane:nth-of-type(2) .canvas', { position: { x: 500, y: 600 } });
  await p.keyboard.press('Control+Shift+l');
  await p.waitForFunction(() => document.querySelectorAll('.lock-screen').length === 2);
  await enter(PIN);
  await p.waitForSelector('[data-el="i1"]');
  await p.click('.pane:nth-of-type(2) .pane-btn[aria-label="Close this pane"]');
});

await check('LK5', 'Five minutes without activity lock it; activity keeps it open; the server stops too', async () => {
  await unlockAll();
  await open('#/b/vault');
  await p.waitForSelector('[data-el="v1"]');
  await p.clock.runFor(4 * 60_000);
  await p.mouse.move(400, 400);
  await p.mouse.move(420, 410);
  await p.clock.runFor(4 * 60_000);
  assert(await p.$('[data-el="v1"]'), 'locked although there was activity');
  await p.clock.runFor(70_000);
  await lockedScreen();
  await wait(400);
  assert(!/VAULT-SECRET/.test(await text()), 'server still serves it');
  // The computer slept: the first mouse move afterwards must not keep it open.
  await enter(PIN);
  await p.waitForSelector('[data-el="v1"]');
  await p.clock.pauseAt(new Date(Date.now() + 60 * 60_000));
  await p.mouse.move(500, 420);
  await p.clock.resume();
  await lockedScreen();
});

await check('LK6', 'Undo, paste and search give nothing away after locking', async () => {
  await unlockAll();
  await open('#/b/vault');
  await p.click('[data-el="v1"]');
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('Control+c');
  await p.keyboard.press('Control+Shift+l');
  await lockedScreen();
  assert(await p.$eval('[title^="Undo"]', (n) => n.disabled), 'undo still offers locked changes');
  await p.click('[data-crumb="root"]');
  await p.waitForSelector('[data-el="open"]');
  await p.keyboard.press('Control+k');
  await p.keyboard.type('SECRET');
  await wait(300);
  assert(!/VAULT-SECRET|INNER-SECRET|DIARY-SECRET/.test(await p.content()), 'search finds locked text');
  await p.keyboard.press('Escape');
});

await check('LK7', 'Export, files, ZIP and moving things out: nothing leaves a locked board', async () => {
  await post('/api/boards-lock', {});
  const backup = await (await p.request.get(`${B}/api/export`)).json();
  assert(!/SECRET/.test(JSON.stringify(backup)) && backup.lockedLeftOut === 2, `export: ${backup.lockedLeftOut}`);
  assert((await p.request.get(`${B}${pic}`)).status() === 403, 'picture opens by its address');
  assert((await p.request.get(`${B}${pic.replace('/files/', '/files/%2e/')}`)).status() >= 400, 'odd address opens it');
  assert((await p.request.get(`${B}${shared}`)).ok(), 'a picture also used on an open board is blocked');
  const zip = await p.request.get(`${B}/api/board-files/vault`);
  assert(!(await zip.body()).includes('secret'), 'ZIP has the files');
  const moved = await (await ops([el('inner', 'board', 'root', { title: 'Inner' }), el('v1', 'note', 'open', { html: 'x' }), { op: 'del', id: 'i1' }, { op: 'del', id: 'vault' }, el('drop', 'note', 'vault', { html: 'in' }), el('o2', 'note', 'open', { html: 'fine' })])).json();
  assert(moved.applied === 1 && moved.refused.length === 5, JSON.stringify(moved));
  assert(stored('inner').parentId === 'vault' && stored('i1') && stored('vault') && !stored('drop') && stored('o2'), 'a refused change was made');
  assert((await post('/api/import', { elements: [], mode: 'replace' })).status() === 403, 'replace would delete locked boards');
  const merged = await (await post('/api/import', { elements: [el('inner', 'board', 'root', { title: 'Inner' }).el, el('o3', 'note', 'open', { html: 'fine' }).el], mode: 'merge' })).json();
  assert(merged.imported === 1 && merged.skipped === 1 && stored('inner').parentId === 'vault', 'import moved a locked sub-board out');
  await unlockAll();
  const seen = await p.request.get(`${B}${pic}`);
  assert(seen.ok() && seen.headers()['cache-control'] === 'no-store', `unlocked picture: ${seen.status()} ${seen.headers()['cache-control']}`);
  fact('export, file, ZIP, move out, delete, drop in, import: all refused while locked');
});

await check('LK8', 'Only a browser that entered the PIN is in: not another one, not a forged or expired cookie', async () => {
  await unlockAll();
  const cookies = await p.context().cookies(B);
  const [sid, unlock] = ['cn_sid', 'cn_unlocked'].map((n) => cookies.find((c) => c.name === n).value);
  const see = async (cookie) => /VAULT-SECRET/.test(await (await fetch(`${B}/api/state`, { headers: { cookie: `cn_sid=${sid}; ${cookie}` } })).text());
  assert(await see(`cn_unlocked=${unlock}`), 'the real cookie should work');
  assert(!(await see('')), 'no cookie');
  const [key, exp, sig] = decodeURIComponent(unlock).split('.');
  assert(!(await see(`cn_unlocked=${key}.${Number(exp) + 60_000}.${sig}`)), 'expiry can be changed');
  assert(!(await see(`cn_unlocked=vault.${exp}.${sig}`)), 'key can be changed');
  const minutes = (Number(exp) - Date.now()) / 60_000;
  assert(minutes > 5 && minutes <= 7.01, `expires in ${minutes} min`);
  fact(`unlock cookie runs out by itself after ${minutes.toFixed(1)} minutes`);
});

await check('LK9', "Can't put cards into a locked board or delete it for good; moving it to the Trash and back works", async () => {
  await post('/api/boards-lock', {});
  await open();
  const a = await p.locator('[data-el="open"]').boundingBox();
  const v = await p.locator('[data-el="vault"]').boundingBox();
  await p.mouse.move(a.x + 30, a.y + 30);
  await p.mouse.down();
  for (let i = 1; i <= 10; i++) await p.mouse.move(a.x + 30 + ((v.x - a.x) * i) / 10, a.y + 30 + ((v.y - a.y) * i) / 10);
  await p.mouse.up();
  await wait(900);
  assert(stored('open').parentId === 'root', 'dropped into a locked board');
  await p.click('[data-el="diary"]');
  await p.keyboard.press('Delete');
  await wait(900);
  assert(stored('diary').section === 'trash', 'not trashed');
  await p.evaluate(() => document.querySelector('[title="More"]').click());
  await p.locator('.menu button', { hasText: 'Trash' }).click();
  await p.locator('.side-panel .danger, .side .danger, aside .danger').first().click();
  await wait(900);
  assert(stored('diary') && stored('d1'), 'locked board deleted for good');
  await p.locator('aside button', { hasText: 'Restore' }).first().click();
  await wait(900);
  assert(stored('diary').section === 'canvas', 'not restored');
});

await check('LK10', 'Another tab locks and unlocks together with this one', async () => {
  await unlockAll();
  await open('#/b/vault');
  await p.waitForSelector('[data-el="v1"]');
  const q = await p.context().newPage();
  await q.goto(`${B}/#/b/diary`);
  await q.waitForSelector('[data-el="d1"]');
  await p.click('.lock-now-btn');
  await lockedScreen(q);
  await lockedScreen(p);
  await wait(1800);
  await enter(PIN, q);
  await q.waitForSelector('[data-el="d1"]');
  await p.waitForSelector('[data-el="v1"]');
  await q.close();
});

await check('LK11', 'Edits made while offline when it locks are kept and saved after unlocking', async () => {
  await unlockAll();
  await open('#/b/vault');
  await p.route('**/api/ops', (r) => r.abort());
  await p.click('[data-el="v1"]');
  await p.keyboard.press('Shift+ArrowRight');
  const before = stored('v1').x;
  await wait(700);
  await p.click('.lock-now-btn');
  await lockedScreen();
  await p.unroute('**/api/ops');
  await wait(3500);
  assert(stored('v1')?.x === before, 'saved or deleted while locked');
  await enter(PIN);
  await p.waitForSelector('[data-el="v1"]');
  await wait(1200);
  assert(stored('v1').x === before + 10, `edit lost: ${stored('v1').x} vs ${before + 10}`);
});

await check('LK12', 'The server locked first: the last edit is refused, kept, and saved after unlocking', async () => {
  await unlockAll();
  await open('#/b/vault');
  await p.waitForSelector('[data-el="v1"]');
  const before = stored('v1').x;
  await post('/api/boards-lock', {});
  await p.click('[data-el="v1"]');
  await p.keyboard.press('Shift+ArrowRight');
  await lockedScreen();
  await wait(600);
  assert(stored('v1').x === before, 'changed while locked');
  await enter(PIN);
  await p.waitForSelector('[data-el="v1"]');
  await wait(1200);
  assert(stored('v1').x === before + 10, 'edit lost');
});

await check('LK13', 'A copy of a locked board is locked too; removing the lock needs the PIN and leaves no trace', async () => {
  await unlockAll();
  await open();
  await p.click('[data-el="diary"]');
  await p.keyboard.press('Control+d');
  await wait(1500);
  const copy = (await all()).find((e) => e.type === 'board' && e.content.title === 'Diary' && e.id !== 'diary');
  assert(copy?.content.protected && copy.content.unlocked, `copy: ${JSON.stringify(copy?.content)}`);
  await menu('diary', 'Remove Lock');
  await p.locator('.dialog .pin-input').fill(PIN);
  await p.waitForSelector('.dialog', { state: 'detached' });
  await wait(400);
  assert(/1 card/.test(await p.textContent('[data-el="diary"]')), 'card still looks locked');
  await ops([{ op: 'put', el: { ...stored('diary'), content: { title: 'Diary', protected: true, unlocked: true } } }]);
  assert(!('protected' in stored('diary').content), 'lock mark stored');
});

await check('LK14', 'Change the PIN; forget it and reset it with the account password', async () => {
  assert((await post('/api/lock-pin', { current: '000001', next: '739154' })).status() === 401, 'changed without the PIN');
  assert((await post('/api/lock-pin', { current: PIN, next: '739154' })).ok(), 'change failed');
  await post('/api/boards-lock', {});
  assert((await post('/api/board-unlock', { id: 'vault', code: PIN })).status() === 401, 'old PIN works');
  assert((await post('/api/lock-pin-reset', { password: 'wrong-password', pin: PIN })).status() === 401, 'reset with a wrong password');
  await open('#/b/vault');
  await lockedScreen();
  await p.click('.lock-screen .link-btn');
  // Step one only asks who you are; the new PIN comes after the right password.
  assert((await p.locator('.dialog .pin-input').count()) === 0, 'new PIN asked before the password was checked');
  assert((await p.locator('.dialog input[type=password]').count()) === 0, 'a password field: the browser would fill it in');
  await p.fill('.dialog .secret-input', 'wrong-password');
  await p.click('.dialog .primary');
  await p.waitForSelector('.dialog .error-text');
  assert((await p.locator('.dialog .pin-input').count()) === 0, 'a wrong password got to the next step');
  await shot(p, 'wrong account password');
  await p.fill('.dialog .secret-input', PASS);
  await p.click('.dialog .primary');
  await p.waitForSelector('.dialog .pin-input');
  await p.locator('.dialog .pin-input').nth(0).fill(PIN);
  await p.locator('.dialog .pin-input').nth(1).fill(PIN);
  await shot(p, 'forgotten PIN');
  await p.click('.dialog .primary');
  await p.waitForSelector('[data-el="v1"]');
  // Change PIN in Account: the current one first, too.
  await p.click('[title="More"]');
  await p.locator('.menu button', { hasText: 'Account' }).click();
  await p.locator('.dialog button', { hasText: 'Change PIN' }).click();
  const pins = p.locator('.dialog .pin-input');
  await pins.fill('000001');
  await p.waitForSelector('.dialog .error-text');
  assert((await pins.count()) === 1, 'a wrong PIN got to the next step');
  await pins.fill(PIN);
  await p.waitForFunction(() => document.querySelectorAll('.dialog .pin-input').length === 2);
  await pins.nth(0).fill('739154');
  await pins.nth(1).fill('739154');
  await p.click('.dialog .primary');
  await p.waitForSelector('.dialog', { state: 'detached' });
  assert((await post('/api/lock-pin', { current: '739154', next: PIN })).ok(), 'PIN not changed in Account');
});

await check('LK15', 'A board locked with its own password before PINs still opens with it, and can move to the PIN', async () => {
  const d = db();
  const salt = 'ab'.repeat(16);
  const user = d.prepare('SELECT id FROM users').get().id;
  d.prepare('INSERT OR REPLACE INTO board_locks (user_id, board_id, salt, hash) VALUES (?, ?, ?, ?)').run(user, 'diary', salt, crypto.scryptSync('old-password', salt, 32).toString('hex'));
  d.close();
  await unlockAll();
  assert(!/DIARY-SECRET/.test(JSON.stringify((await all()).filter((e) => e.parentId === 'diary'))), 'the PIN opened it');
  await open('#/b/diary');
  await p.fill('.lock-screen .secret-input', 'old-password');
  await shot(p, 'older board password');
  await p.keyboard.press('Enter');
  await p.waitForSelector('[data-el="d1"]');
  await post('/api/boards-lock', {});
  assert((await post('/api/lock-pin-reset', { password: PASS, pin: PIN, id: 'diary' })).ok(), 'reset');
  await post('/api/boards-lock', {});
  assert((await post('/api/board-unlock', { id: 'diary', code: PIN })).ok(), 'not moved to the PIN');
});

await check('LK16', "Phone reminders from a locked board don't say what they're about", async () => {
  await unlockAll();
  const at = new Date(Date.now() - 1000).toISOString().slice(0, 16);
  const rem = (id, parentId, title) => el(id, 'reminder', parentId, { title, note: `${title} note`, at, tz: 'UTC', repeat: 'none' });
  await ops([el('root', 'board', '__system', { title: 'Home', notify: { topic: 'test-topic-locks', appUrl: B } }), rem('r1', 'inner', 'REM-SECRET'), rem('r2', 'open', 'Water plants')]);
  for (let i = 0; i < 30 && sent.length < 2; i++) await wait(200);
  assert(sent.some((m) => m.title.includes('Water plants')), `nothing sent: ${JSON.stringify(sent)}`);
  assert(sent.length === 2 && !/REM-SECRET/.test(JSON.stringify(sent)), JSON.stringify(sent));
  fact(`phone shows “${sent.find((m) => !m.title.includes('Water')).title}”`);
});

await check('LK17', 'On a phone: the lock screen fits and Lock now is in the ⋯ menu', async () => {
  await post('/api/boards-lock', {});
  await p.setViewportSize({ width: 340, height: 640 });
  await open('#/b/vault');
  await lockedScreen();
  const b = await p.locator('.lock-screen .pin-boxes').boundingBox();
  assert(b.x >= 0 && b.x + b.width <= 340, `boxes at ${b.x}–${b.x + b.width}`);
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page scrolls sideways');
  await shot(p, 'lock screen on a small phone');
  await enter(PIN);
  await p.waitForSelector('.lock-screen', { state: 'detached' });
  await p.click('[title="More"]');
  await p.locator('.menu button', { hasText: 'Lock Now' }).click();
  await lockedScreen();
});

await check('LK18', 'Five wrong tries in 15 minutes, for the PIN and for the account password, even all at once', async () => {
  const guess = (url, data) => Promise.all(Array.from({ length: 12 }, () => post(url, data))).then((rs) => rs.map((r) => r.status()).sort().join());
  const want = [...Array(5).fill(401), ...Array(7).fill(429)].join();
  const pins = await guess('/api/board-unlock', { id: 'vault', code: '000001' });
  assert(pins === want, `PIN: ${pins}`);
  assert((await post('/api/board-unlock', { id: 'vault', code: PIN })).status() === 429, 'the right PIN during the wait');
  const passwords = await guess('/api/lock-pin-check', { password: 'guess-guess' });
  assert(passwords === want, `password: ${passwords}`);
  assert((await post('/api/lock-pin-reset', { password: PASS, pin: PIN })).status() === 429, 'reset during the wait');
  assert((await post('/api/account/password', { current: PASS, next: 'another-password' })).status() === 429, 'change password is a way around');
  fact('12 guesses at once → 5 checked, 7 refused');
});

ntfy.close();
await suite.finish();
