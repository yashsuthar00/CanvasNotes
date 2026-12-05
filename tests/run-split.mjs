// Split view: the Split button adds a pane that first shows every board; any
// board (even the same one twice) opens there with its own pan and zoom. One
// pane can fill the window and the others come back. Cards dragged between
// panes move (Shift), copy (Ctrl) or link (Ctrl Shift); a plain drop asks.
// Files dropped from outside land in the pane they're dropped on, and the
// layout survives a reload.
//   node tests/run-split.mjs [check ids]      (port 5220)
import { createSuite, rand, assert, wait, PNG } from './harness.mjs';

const suite = await createSuite('split');
const { check, shot, fact } = suite;
const S = await suite.startServer('main', 5220);
const B = S.base;
const p = await suite.newPage({ viewport: { width: 1400, height: 860 } });
await suite.signup(p, B, `split-${rand()}@example.com`, 'owner-password');
const board = (id, title, x) => ({ op: 'put', el: { id, type: 'board', parentId: 'root', section: 'canvas', x, y: 100, z: 1, w: 120, columnId: null, createdAt: 1, updatedAt: 1, content: { title } } });
const note = (id, parentId, x, y, text) => ({ op: 'put', el: { id, type: 'note', parentId, section: 'canvas', x, y, z: 1, w: 220, columnId: null, createdAt: 1, updatedAt: 1, content: { html: `<p>${text}</p>` } } });
await p.request.post(`${B}/api/ops`, {
  data: { ops: [board('alpha', 'Alpha plans', 100), board('beta', 'Beta ideas', 300), note('a1', 'alpha', 120, 120, 'Alpha one'), note('a2', 'alpha', 120, 210, 'Alpha two'), note('a3', 'alpha', 420, 120, 'Alpha three'), note('b1', 'beta', 150, 150, 'Beta one')] },
});
await p.goto(`${B}/#/b/alpha`);
await p.waitForSelector('[data-el="a1"]');
await wait(300);

const els = async () => Object.values((await (await p.request.get(`${B}/api/state`)).json()).elements);
const server = async () => Object.fromEntries((await els()).map((e) => [e.id, e]));
const box = (sel) => p.locator(sel).first().boundingBox();
const paneSel = (i) => `.pane:nth-of-type(${i})`;
const drag = async (from, to, mods = []) => {
  const a = await box(from);
  const [x, y] = [a.x + 30, a.y + 14];
  for (const m of mods) await p.keyboard.down(m);
  await p.mouse.move(x, y);
  await p.mouse.down();
  for (let i = 1; i <= 12; i++) await p.mouse.move(x + ((to.x - x) * i) / 12, y + ((to.y - y) * i) / 12);
  await wait(80);
  return async () => {
    await p.mouse.up();
    for (const m of mods) await p.keyboard.up(m);
    await wait(900);
  };
};

await check('SP1', 'Split opens a second pane on the Home board itself (a real canvas); a board card opens there', async () => {
  assert((await p.$$('.pane-header')).length === 0, 'a single board shows pane headers');
  await p.click('.split-btn');
  await p.waitForSelector(`${paneSel(2)} .canvas [data-el="beta"]`);
  assert(!(await p.$('.board-picker')), 'a list of names was shown instead of the board');
  assert(await p.$eval(paneSel(2), (n) => n.classList.contains('pane-active')), 'new pane is not active');
  await shot(p, 'new pane shows Home as a canvas');
  await p.dblclick(`${paneSel(2)} [data-el="beta"]`);
  await p.waitForSelector(`${paneSel(2)} [data-el="b1"]`);
  assert((await p.$$('.pane')).length === 2, 'not two panes');
  assert((await p.$eval('.crumb.current', (n) => n.textContent)).includes('Beta'), 'top bar does not follow the active pane');
  assert((await p.evaluate(() => location.hash)) === '#/b/beta', `hash ${await p.evaluate(() => location.hash)}`);
  const [l, r] = [await box(paneSel(1)), await box(paneSel(2))];
  assert(r.x > l.x + l.width - 10 && Math.abs(l.width - r.width) < 4, 'panes are not side by side');
  assert((await p.$eval(`${paneSel(1)} [data-el="a1"]`, (n) => !!n)), 'first pane lost its board');
  await shot(p, 'two boards side by side');
  fact(`panes ${Math.round(l.width)} + ${Math.round(r.width)} px wide`);
});

await check('SP2', 'Clicking a pane makes it active; the same board can open twice with its own zoom', async () => {
  await p.click(`${paneSel(1)} .canvas`, { position: { x: 600, y: 600 } });
  assert(await p.$eval(paneSel(1), (n) => n.classList.contains('pane-active')), 'first pane not active after click');
  assert((await p.evaluate(() => location.hash)) === '#/b/alpha', 'hash did not follow');
  await p.keyboard.press('Control+Backslash');
  await p.waitForSelector(`${paneSel(3)} [data-el="alpha"]`);
  // The board list is still there from the pane's title.
  await p.click(`${paneSel(3)} .pane-title`);
  await p.waitForSelector(`${paneSel(3)} .board-picker`);
  await p.click(`${paneSel(3)} .board-picker-item:has-text("Alpha plans")`);
  await p.waitForSelector(`${paneSel(3)} [data-el="a1"]`);
  assert((await p.$$('[data-el="a1"]')).length === 2, 'same board not shown twice');
  const t = (i) => p.$eval(`${paneSel(i)} .world`, (n) => n.style.transform);
  const before = await t(1);
  const third = await box(paneSel(3));
  await p.mouse.move(third.x + third.width / 2, third.y + third.height / 2);
  await p.keyboard.down('Control');
  await p.mouse.wheel(0, -300);
  await p.keyboard.up('Control');
  await wait(200);
  assert((await t(3)) !== before, 'third pane did not zoom');
  assert((await t(1)) === before, `zooming one pane changed the other (${before} → ${await t(1)})`);
  await shot(p, 'three panes, same board twice');
});

await check('SP3', 'Fill the window with one pane and bring the others back (button and Ctrl Alt Enter)', async () => {
  await p.click(`${paneSel(2)} .pane-header .pane-btn[aria-label^="Fill"]`);
  await wait(200);
  assert((await p.$$('.pane')).length === 1, 'others still shown');
  assert((await p.$$('[data-el="b1"]')).length === 1, 'the filled pane is not Beta');
  const full = await box('.pane');
  assert(full.width > 1200, `filled pane only ${full.width}px`);
  await shot(p, 'one pane fills the window');
  await p.click('.pane-header .pane-btn[aria-label^="Show all"]');
  await wait(200);
  assert((await p.$$('.pane')).length === 3, 'panes not back');
  await p.keyboard.press('Control+Alt+Enter');
  await wait(200);
  assert((await p.$$('.pane')).length === 1, 'shortcut did not fill the window');
  await p.keyboard.press('Control+Alt+Enter');
  await wait(200);
  assert((await p.$$('.pane')).length === 3, 'shortcut did not bring panes back');
  await p.keyboard.press('Alt+1');
  await wait(100);
  assert(await p.$eval(paneSel(1), (n) => n.classList.contains('pane-active')), 'Alt 1 did not pick pane 1');
});

await check('SP4', 'Shift-drag moves a card into the other pane\'s board, where it was dropped', async () => {
  const target = await box(paneSel(2));
  const at = { x: target.x + 260, y: target.y + 360 };
  const end = await drag(`${paneSel(1)} [data-el="a1"]`, at, ['Shift']);
  assert(await p.$eval(paneSel(2), (n) => !!n.querySelector('.pane-drop-target')), 'target pane not highlighted');
  assert((await p.$eval('.pane-drop-chip', (n) => n.textContent)).includes('Move here'), 'chip does not say Move');
  await shot(p, 'shift drag over the other pane');
  await end();
  const a1 = (await server()).a1;
  assert(a1.parentId === 'beta', `a1 is in ${a1.parentId}`);
  const r = await box(`${paneSel(2)} [data-el="a1"]`);
  assert(Math.abs(r.x + 30 - at.x) < 40 && Math.abs(r.y + 14 - at.y) < 40, `landed at ${Math.round(r.x)},${Math.round(r.y)} for drop ${at.x},${at.y}`);
  assert(!(await p.$(`${paneSel(1)} [data-el="a1"]`)), 'still shown in the source pane');
  await shot(p, 'moved card in the other board');
});

await check('SP5', 'Ctrl-drag copies; the original stays', async () => {
  const target = await box(paneSel(2));
  const end = await drag(`${paneSel(1)} [data-el="a2"]`, { x: target.x + 420, y: target.y + 200 }, ['Control']);
  assert((await p.$eval('.pane-drop-chip', (n) => n.textContent)).includes('Copy here'), 'chip does not say Copy');
  await end();
  const all = await els();
  assert(all.find((e) => e.id === 'a2').parentId === 'alpha', 'original moved');
  const copy = all.find((e) => e.parentId === 'beta' && e.content.html === '<p>Alpha two</p>');
  assert(copy && copy.id !== 'a2', 'no copy in Beta');
});

await check('SP6', 'A plain drop asks Move / Copy / Link; Esc cancels, Link makes a synced copy', async () => {
  const target = await box(paneSel(2));
  let end = await drag(`${paneSel(1)} [data-el="a3"]`, { x: target.x + 300, y: target.y + 300 });
  assert((await p.$eval('.pane-drop-chip', (n) => n.textContent)).includes('Drop for options'), 'chip does not offer options');
  await end();
  await p.waitForSelector('.drop-menu');
  const items = await p.$$eval('.drop-menu button span', (n) => n.map((x) => x.textContent));
  assert(['Move here', 'Copy here', 'Link here', 'Cancel'].every((x) => items.includes(x)), `menu ${items}`);
  await shot(p, 'drop menu');
  await p.keyboard.press('Escape');
  await wait(400);
  assert(!(await p.$('.drop-menu')), 'menu still open');
  assert((await server()).a3.parentId === 'alpha', 'Esc still changed something');
  end = await drag(`${paneSel(1)} [data-el="a3"]`, { x: target.x + 300, y: target.y + 300 });
  await end();
  await p.click('.drop-menu button:has-text("Link here")');
  await wait(900);
  const all = await els();
  const orig = all.find((e) => e.id === 'a3');
  const linked = all.find((e) => e.parentId === 'beta' && e.syncId && e.syncId === orig.syncId);
  assert(orig.parentId === 'alpha' && linked, 'no synced copy');
});

await check('SP7', 'A file dropped from outside lands in the pane it is dropped on', async () => {
  const target = await box(paneSel(2));
  const dt = await p.evaluateHandle((b64) => {
    const d = new DataTransfer();
    d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'dropped.png', { type: 'image/png' }));
    return d;
  }, PNG.toString('base64'));
  const pos = { clientX: target.x + 200, clientY: target.y + 330 };
  const canvas = p.locator(`${paneSel(2)} .canvas`);
  await canvas.dispatchEvent('dragover', { dataTransfer: dt, ...pos });
  await canvas.dispatchEvent('drop', { dataTransfer: dt, ...pos });
  let img;
  for (let i = 0; i < 30 && !img; i++) {
    await wait(300);
    img = (await els()).find((e) => e.type === 'image' && e.parentId === 'beta');
  }
  assert(img, 'no image in Beta');
  assert(await p.$eval(paneSel(2), (n) => n.classList.contains('pane-active')), 'drop did not activate the pane');
});

await check('SP10', 'Dropping on a board card in another pane puts the cards inside that board', async () => {
  await p.click(`${paneSel(1)} .pane-title`);
  await p.click(`${paneSel(1)} .board-picker-item:has-text("Home")`);
  await p.waitForSelector(`${paneSel(1)} [data-el="beta"]`);
  await p.click(`${paneSel(2)} .pane-title`);
  await p.click(`${paneSel(2)} .board-picker-item:has-text("Alpha plans")`);
  await p.waitForSelector(`${paneSel(2)} [data-el="a2"]`);
  const b = await box(`${paneSel(1)} [data-el="beta"]`);
  const end = await drag(`${paneSel(2)} [data-el="a2"]`, { x: b.x + b.width / 2, y: b.y + b.height / 2 }, ['Shift']);
  assert(await p.$eval(`${paneSel(1)} [data-el="beta"]`, (n) => n.classList.contains('pane-into')), 'board card not highlighted');
  await shot(p, 'dragging onto a board card in the other pane');
  await end();
  const a2 = (await server()).a2;
  assert(a2.parentId === 'beta', `a2 is in ${a2.parentId}`);
  assert(!(await p.$('.pane-into')), 'highlight left behind');
});

await check('SP11', 'A board moved to the Trash while open in another pane: that pane goes Home', async () => {
  await p.click(`${paneSel(2)} .pane-title`);
  await p.click(`${paneSel(2)} .board-picker-item:has-text("Beta ideas")`);
  await p.waitForSelector(`${paneSel(2)} [data-el="b1"]`);
  await p.click(`${paneSel(1)} [data-el="beta"]`);
  await p.keyboard.press('Delete');
  await p.waitForSelector(`${paneSel(2)} [data-el="alpha"]`);
  assert(!(await p.$(`${paneSel(2)} [data-el="b1"]`)), 'trashed board still shown');
  assert((await p.$eval(`${paneSel(2)} .pane-title`, (n) => n.textContent)).includes('Home'), 'pane title not Home');
  await p.click(`${paneSel(1)} .pane-title`);
  await p.click(`${paneSel(1)} .board-picker-item:has-text("Alpha plans")`);
  await p.waitForSelector(`${paneSel(1)} [data-el="a3"]`);
});

await check('SP8', 'The layout comes back after a reload; closing panes returns to one board', async () => {
  await p.click(`${paneSel(1)} .canvas`, { position: { x: 500, y: 300 } });
  await wait(400);
  await p.reload();
  await p.waitForSelector('.pane:nth-of-type(3) .canvas');
  assert((await p.$$('.pane')).length === 3, 'panes lost on reload');
  assert(await p.$eval(paneSel(1), (n) => n.classList.contains('pane-active')), 'active pane lost');
  await p.click(`${paneSel(3)} .pane-header .pane-btn[aria-label="Close this pane"]`);
  await p.click(`${paneSel(2)} .pane-header .pane-btn[aria-label="Close this pane"]`);
  await wait(200);
  assert((await p.$$('.pane')).length === 1 && (await p.$$('.pane-header')).length === 0, 'not back to one board');
  assert(await p.$('[data-el="a3"]'), 'remaining pane lost its board');
});

await check('SP9', 'On a phone the panes stack one above the other', async () => {
  const q = await suite.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  await q.context().addCookies((await p.context().cookies()).map((c) => c));
  await q.goto(`${B}/#/b/alpha`);
  await q.waitForSelector('.canvas');
  await q.click('.split-btn');
  await q.waitForSelector('.pane:nth-of-type(2) [data-el="alpha"]');
  const [a, b] = [await q.locator('.pane').nth(0).boundingBox(), await q.locator('.pane').nth(1).boundingBox()];
  assert(b.y > a.y + a.height - 10 && a.width > 370, `not stacked: ${JSON.stringify([a, b])}`);
  await shot(q, 'phone stacked panes');
});

await suite.finish();
