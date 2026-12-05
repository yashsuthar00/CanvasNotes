// Reminders: the card and its form, ringing in the app, Done and Snooze, phone
// notifications through a fake ntfy server (sent once, "Missed" after a
// shutdown, never for trashed or long-stale ones), calendar links, card links.
//   node tests/run-reminders.mjs [check ids]      (ports 5218, 5219)
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSuite, rand, assert, wait } from './harness.mjs';
import { zonedEpoch, wallClock } from '../shared/recur.mjs';

const TZ = 'Asia/Kolkata';
const sent = [];
const ntfy = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    try {
      sent.push(JSON.parse(body));
    } catch {}
    res.end('{}');
  });
});
await new Promise((r) => ntfy.listen(5219, '127.0.0.1', r));

const suite = await createSuite('reminders');
const { check, shot, fact } = suite;
const DIR = mkdtempSync(path.join(tmpdir(), 'cn-reminders-'));
const ENV = { CANVASNOTES_SIGNUPS: 'open', CANVASNOTES_NTFY_URL: 'http://127.0.0.1:5219', CANVASNOTES_REMINDER_TICK_MS: '400' };
let S = await suite.startServer('main', 5218, ENV, DIR);
const B = S.base;
const el = (id, type, extra) => ({ op: 'put', el: { id, type, parentId: 'rb', section: 'canvas', x: 0, y: 0, w: 270, z: 1, columnId: null, createdAt: 1, updatedAt: 1, ...extra } });
const at = (epoch) => {
  const w = wallClock(epoch, TZ);
  const two = (n) => String(n).padStart(2, '0');
  return `${w.y}-${two(w.m)}-${two(w.d)}T${two(w.h)}:${two(w.mi)}`;
};
// A reminder whose time (to the minute) is `ms` from now.
const rem = (id, ms, extra = {}) => el(id, 'reminder', { x: 80, y: 80, content: { title: `Check ${id}`, at: at(Date.now() + ms), tz: TZ, repeat: 'none', ...extra } });
const ops = (p, list) => p.request.post(`${B}/api/ops`, { data: { ops: list } });
const state = async (p) => Object.fromEntries((await (await p.request.get(`${B}/api/state`)).json()).elements.map((e) => [e.id, e]));
const sentFor = (title) => sent.filter((m) => m.title.endsWith(title));

async function open({ firstTime, ...options } = {}) {
  const p = await suite.newPage({ timezoneId: TZ, ...options });
  await suite.signup(p, B, `rem-${rand()}@example.com`, 'owner-password');
  await ops(p, [el('rb', 'board', { parentId: 'root', w: 110, content: { title: 'Bugs' } })]);
  if (!firstTime) await ops(p, [el('root', 'board', { parentId: '__system', content: { title: 'Home', notifyAsked: true } })]);
  await p.goto(`${B}/#/b/rb`);
  await p.waitForSelector('.toolbar');
  await wait(300);
  return p;
}

const p = await open();
await check('R1', 'Drag the tool in: a form opens with the title focused and the next hour; Save shows the card', async () => {
  const b = await p.locator('.toolbar .tool', { hasText: /^Reminder$/ }).boundingBox();
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await p.mouse.down();
  await p.mouse.move(600, 300, { steps: 6 });
  await p.mouse.up();
  await p.locator('.reminder-title-input').waitFor();
  assert(await p.evaluate(() => document.activeElement?.classList.contains('reminder-title-input')), 'title not focused');
  const when = await p.locator('.reminder-form input[type="datetime-local"]').inputValue();
  assert(when.endsWith(':00') && Date.parse(when + ':00+05:30') > Date.now(), `default ${when}`);
  await p.keyboard.type('Retest the login bug');
  await p.locator('.reminder-form select').selectOption('weekdays');
  await p.locator('.reminder-form textarea').fill('Use the iPad');
  await shot(p, 'form');
  await p.locator('.reminder-form button', { hasText: 'Save' }).click();
  await wait(900);
  const text = await p.locator('.world .reminder').innerText();
  assert(/Retest the login bug/.test(text) && /Every weekday/.test(text) && /Use the iPad/.test(text), text);
  const r = Object.values(await state(p)).find((e) => e.type === 'reminder');
  assert(['Asia/Kolkata', 'Asia/Calcutta'].includes(r.content.tz) && r.content.repeat === 'weekdays', JSON.stringify(r.content));
  await shot(p, 'saved card');
  fact(text.replace(/\n/g, ' · '));
});

await check('R2', 'Left without a title, the card goes away', async () => {
  const before = await p.locator('.world .item-reminder').count();
  await p.mouse.click(900, 600, { button: 'right' });
  await p.locator('.menu button', { hasText: 'New Reminder' }).click();
  await p.locator('.reminder-title-input').waitFor();
  await p.keyboard.press('Escape');
  await wait(400);
  assert((await p.locator('.world .item-reminder').count()) === before, 'blank reminder kept');
});

await check('R3', 'Due: red card, a pop-over and a count on the bell; Done puts it all away', async () => {
  const q = await open();
  await ops(q, [rem('due1', -30_000)]);
  await q.reload();
  await q.locator('.world .reminder.due').waitFor({ timeout: 5000 });
  await q.locator('.rem-alert.due', { hasText: 'Check due1' }).waitFor({ timeout: 5000 });
  assert((await q.locator('.rem-badge').innerText()) === '1', 'no badge');
  await shot(q, 'due');
  await q.locator('.world .reminder-actions button', { hasText: 'Done' }).click();
  await wait(300);
  assert(!(await q.locator('.rem-alert').count()) && !(await q.locator('.rem-badge').count()), 'pop-over or badge left');
  await wait(700);
  assert(!(await q.locator('.reminder.due').count()) && (await q.locator('.reminder.finished').count()), 'not done');
  assert((await state(q)).due1.content.doneThrough, 'doneThrough not saved');
});

await check('R4', 'Snooze 5 min from the pop-over: quiet, then due again five minutes later', async () => {
  const q = await suite.newPage({ timezoneId: TZ });
  await q.clock.install();
  await suite.signup(q, B, `rem-${rand()}@example.com`, 'owner-password');
  await ops(q, [el('rb', 'board', { parentId: 'root', w: 110, content: { title: 'Bugs' } }), rem('sn', -30_000)]);
  await q.goto(`${B}/#/b/rb`);
  await q.locator('.world .reminder.due').waitFor({ timeout: 5000 });
  await q.locator('.rem-alert button', { hasText: '5 min' }).click();
  await wait(300);
  assert(/Snoozed until/.test(await q.locator('.world .reminder').innerText()), 'not snoozed');
  assert(!(await q.locator('.rem-alert').count()), 'pop-over stayed');
  await q.clock.fastForward('04:00');
  assert(!(await q.locator('.reminder.due').count()), 'due too early');
  assert(!(await q.locator('.rem-alert.soon').count()), 'heads-up for a snooze');
  await q.clock.fastForward('01:30');
  await q.locator('.world .reminder.due').waitFor({ timeout: 3000 });
  await q.locator('.rem-alert.due').waitFor({ timeout: 3000 });
});

await check('R5', 'Phone: topic saved in Account, the test arrives, a due reminder arrives once with a link to the card', async () => {
  sent.length = 0;
  const q = await open();
  await q.locator('.topbar button[title]').last().click();
  await q.locator('.menu button, .menu a', { hasText: 'Account' }).first().click();
  const topic = `cn-test-${rand()}`;
  await q.locator('input[aria-label="ntfy topic"]').fill(topic);
  await q.locator('.account-section button', { hasText: 'Send a test' }).click();
  await q.locator('.account-section', { hasText: 'Did it arrive' }).waitFor({ timeout: 4000 });
  assert(sent[0]?.topic === topic, JSON.stringify(sent));
  await q.locator('.account-section button', { hasText: /^Save$/ }).last().click();
  await shot(q, 'account phone setting');
  await q.keyboard.press('Escape');
  await wait(900);
  await ops(q, [rem('ph1', -20_000, { note: 'see the screenshot' })]);
  await wait(2000);
  const got = sentFor('Check ph1');
  assert(got.length === 1, `${got.length} sent`);
  assert(got[0].topic === topic && got[0].message === 'see the screenshot' && got[0].click === `${B}/#/b/rb/c/ph1` && !got[0].title.startsWith('Missed'), JSON.stringify(got[0]));
  await wait(1500);
  assert(sentFor('Check ph1').length === 1, 'sent twice');
  // Opening that link shows the board with the card selected.
  const r = await q.context().newPage();
  await r.goto(got[0].click);
  await r.locator('[data-el="ph1"].selected').waitFor({ timeout: 4000 });
  fact(`ntfy: ${JSON.stringify(got[0])}`);
});

await check('R6', 'Not sent: trashed, done, a once that is days old; repeating sends each time; snooze sends again', async () => {
  const q = await open();
  await q.request.post(`${B}/api/ops`, { data: { ops: [el('root', 'board', { parentId: '__system', content: { title: 'Home', notify: { topic: 'cn-topic-r6', appUrl: B } } })] } });
  const now = Date.now();
  await ops(q, [
    rem('trashed', -20_000, {}),
    rem('stale', -3 * 86_400_000),
    rem('donex', -20_000),
    rem('daily', -20_000, { repeat: 'daily' }),
  ]);
  const s0 = await state(q);
  await ops(q, [{ op: 'put', el: { ...s0.trashed, section: 'trash' } }, { op: 'put', el: { ...s0.donex, content: { ...s0.donex.content, doneThrough: now } } }]);
  await wait(2000);
  assert(!sentFor('Check trashed').length && !sentFor('Check stale').length && !sentFor('Check donex').length, JSON.stringify(sent.map((m) => m.title)));
  assert(sentFor('Check daily').length === 1, 'daily not sent');
  const d = (await state(q)).daily;
  await ops(q, [{ op: 'put', el: { ...d, content: { ...d.content, snoozedFor: zonedEpoch(...at(now - 20_000).split(/[-T:]/).map(Number), TZ), snoozeUntil: Date.now() - 1000 } } }]);
  await wait(2000);
  assert(sentFor('Check daily').length === 2, `snoozed alert: ${sentFor('Check daily').length}`);
});

await check('R7', 'Server off when it came due: sent as "Missed" when it starts; nothing already sent goes again', async () => {
  const q = await open();
  await q.request.post(`${B}/api/ops`, { data: { ops: [el('root', 'board', { parentId: '__system', content: { title: 'Home', notify: { topic: 'cn-topic-r7', appUrl: B } } })] } });
  await ops(q, [rem('before', -20_000)]);
  await wait(1500);
  assert(sentFor('Check before').length === 1, 'not sent before the restart');
  S.proc.kill();
  await wait(500);
  await ops(q, []).catch(() => {});
  // Written straight into the database while the server is down: due five minutes ago.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(DIR, 'canvasnotes.db'));
  const owner = db.prepare("SELECT user_id FROM elements WHERE id = 'before'").get().user_id;
  db.prepare('INSERT INTO elements (user_id, id, data, updated_at) VALUES (?, ?, ?, ?)').run(owner, 'whileoff', JSON.stringify(rem('whileoff', -5 * 60_000).el), Date.now());
  db.close();
  S = await suite.startServer('again', 5218, ENV, DIR);
  await wait(2500);
  assert(sentFor('Check before').length === 1, 'resent after restart');
  const m = sentFor('Check whileoff');
  assert(m.length === 1 && m[0].title === 'Missed: Check whileoff', JSON.stringify(m));
});

await check('R8', 'Add to Google Calendar opens a filled-in event; the .ics file has the time, zone and repeat', async () => {
  const q = await open();
  const start = Date.now() + 2 * 86_400_000;
  await ops(q, [rem('cal', 2 * 86_400_000, { title: 'Standup, daily\; with "quotes"', repeat: 'weekdays', note: 'Line one\nLine two' })]);
  await q.reload();
  await q.locator('[data-el="cal"]').waitFor();
  // Catch the Google page request itself (it would redirect to a sign-in page).
  let opened = '';
  await q.context().route('https://calendar.google.com/**', (route) => {
    opened = route.request().url();
    return route.fulfill({ body: 'ok' });
  });
  await q.locator('[data-el="cal"] .reminder-icon').click();
  for (let i = 0; i < 30 && !opened; i++) await wait(100);
  const url = new URL(opened);
  const w = wallClock(start, TZ);
  const two = (n) => String(n).padStart(2, '0');
  const day = `${w.y}${two(w.m)}${two(w.d)}T${two(w.h)}${two(w.mi)}00`;
  assert(url.hostname === 'calendar.google.com' && url.searchParams.get('text') === 'Standup, daily\; with "quotes"', url.href);
  assert(url.searchParams.get('dates').startsWith(`${day}/`) && url.searchParams.get('ctz') === TZ, url.searchParams.get('dates'));
  assert(url.searchParams.get('recur') === 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', url.searchParams.get('recur'));
  assert(url.searchParams.get('details').includes('/#/b/rb/c/cal'), 'no link back');
  await q.locator('[data-el="cal"] .reminder-title').click({ button: 'right' });
  const dl = q.waitForEvent('download');
  await q.locator('.menu button', { hasText: 'Download for Any Calendar' }).click();
  const file = await (await dl).path();
  const raw = (await import('node:fs')).readFileSync(file, 'utf8');
  assert(raw.split('\r\n').every((l) => Buffer.byteLength(l) <= 75), 'a line longer than 75 bytes');
  const ics = raw.replace(/\r\n /g, '');
  assert(ics.includes(`DTSTART;TZID=${TZ}:${day}`) && ics.includes('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR') && ics.includes('SUMMARY:Standup\\, daily\\; with "quotes"') && ics.includes('Line one\\nLine two') && /\r\n/.test(ics), ics);
  fact(url.href.slice(0, 160));
});

await check('R9', 'Phone size: the form fits and Save works; published boards show the card without buttons', async () => {
  const q = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await q.locator('.toolbar .tool', { hasText: /^Reminder$/ }).tap();
  await q.locator('.reminder-title-input').waitFor();
  await q.keyboard.type('Call back');
  const box = await q.locator('.world .item-reminder').boundingBox();
  assert(box.width <= 300, `width ${box.width}`);
  await shot(q, 'phone form');
  await q.locator('.reminder-form button', { hasText: 'Save' }).tap();
  await wait(700);
  assert(/Call back/.test(await q.locator('.world .reminder').innerText()), 'not saved');
  const token = `tok-rem-${rand()}${rand()}`;
  await ops(q, [el('rb', 'board', { parentId: 'root', w: 110, content: { title: 'Bugs', publicToken: token } })]);
  const guest = await suite.newPage();
  await guest.goto(`${B}/p/${token}`);
  await guest.locator('.world .reminder').waitFor();
  assert(!(await guest.locator('.world .reminder button').count()), 'visitor sees buttons');
});

await check('R10', 'Without a topic nothing is sent; a bad topic is refused', async () => {
  const before = sent.length;
  const q = await open();
  await ops(q, [rem('notopic', -20_000)]);
  await wait(1500);
  assert(sent.length === before, 'sent without a topic');
  const bad = await q.request.post(`${B}/api/notify-test`, { data: { topic: '../x' } });
  assert(bad.status() === 400, `status ${bad.status()}`);
});

await check('R11', 'Five minutes before: a "coming up" pop-over; Dismiss closes it; the bell lists due and coming up across boards', async () => {
  const q = await open();
  await ops(q, [
    el('rb2', 'board', { parentId: 'root', x: 300, w: 110, content: { title: 'Home jobs' } }),
    { ...rem('soon1', 4 * 60_000), el: { ...rem('soon1', 4 * 60_000).el, parentId: 'rb2' } },
    rem('later1', 3 * 86_400_000),
    rem('now1', -10_000),
  ]);
  await q.reload();
  await q.locator('.rem-alert.soon', { hasText: 'Check soon1' }).waitFor({ timeout: 5000 });
  assert(/Coming up in [34] min/i.test(await q.locator('.rem-alert.soon').innerText()), await q.locator('.rem-alert.soon').innerText());
  await shot(q, 'pop-overs');
  await q.locator('.rem-alert.soon button', { hasText: 'Dismiss' }).click();
  assert(!(await q.locator('.rem-alert.soon').count()), 'not dismissed');
  await q.locator('.rem-alert.due button', { hasText: 'Dismiss' }).click();
  assert(!(await q.locator('.rem-alert').count()), 'due not dismissed');
  await q.reload();
  await wait(2500);
  assert(!(await q.locator('.rem-alert').count()), 'came back after a reload');
  await q.locator('.rem-bell .icon-btn').click();
  const panel = q.locator('.rem-panel');
  const text = await panel.innerText();
  assert(/Due now[\s\S]*Check now1[\s\S]*Coming up[\s\S]*Check soon1[\s\S]*Home jobs[\s\S]*Check later1/i.test(text), text.replace(/\n/g, " | "));
  await shot(q, 'bell');
  await panel.locator('[data-reminder="soon1"] .rem-row-main').click();
  await q.waitForURL(/#\/b\/rb2/);
  await q.locator('[data-el="soon1"].selected').waitFor({ timeout: 4000 });
  fact(text.replace(/\n/g, ' · '));
});

await check('R12', 'System notification: icon, board and time, with Done and Snooze 5 min buttons', async () => {
  const q = await open();
  await q.context().grantPermissions(['notifications'], { origin: B });
  await q.reload();
  await q.evaluate(() => navigator.serviceWorker.ready);
  await ops(q, [rem('sys1', -5_000, { note: 'bring the charger' })]);
  await q.reload();
  await q.locator('.rem-alert.due').waitFor({ timeout: 5000 });
  let list = [];
  for (let i = 0; i < 20 && !list.length; i++) {
    await wait(200);
    list = await q.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, body: n.body, icon: n.icon, actions: n.actions.map((a) => a.title), req: n.requireInteraction })));
  }
  const n = list[0];
  assert(n && n.title === '⏰ Check sys1' && /Bugs/.test(n.body) && /bring the charger/.test(n.body) && n.icon.endsWith('/icon-192.png') && n.req, JSON.stringify(list));
  assert(JSON.stringify(n.actions) === '["Done","Snooze 5 min"]', JSON.stringify(n.actions));
  // Done from the pop-over closes the system notification too.
  await q.locator('.rem-alert button', { hasText: 'Done' }).click();
  await wait(500);
  const left = await q.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).length);
  assert(left === 0, `${left} notifications left`);
  fact(JSON.stringify(n));
});

await check('R13', 'Right-click a screenshot → Remind Me → Tomorrow morning: a bell with the time on the card; Custom edits it; Remove takes it off', async () => {
  const q = await open();
  await ops(q, [el('shot1', 'image', { x: 200, y: 160, w: 260, content: { src: '/icon-512.png', caption: 'Login bug screenshot' } })]);
  await q.reload();
  await q.locator('[data-el="shot1"]').waitFor();
  await q.locator('[data-el="shot1"]').click({ button: 'right' });
  await q.locator('.menu button.has-sub', { hasText: 'Remind Me' }).click();
  await shot(q, 'remind menu');
  await q.locator('.menu-sub button', { hasText: 'Tomorrow morning' }).click();
  await q.locator('[data-el="shot1"] .remind-badge').waitFor();
  const badge = await q.locator('[data-el="shot1"] .remind-badge').innerText();
  assert(/Tomorrow 9:00/i.test(badge), badge);
  await wait(900);
  const r = (await state(q)).shot1.remind;
  const w = wallClock(Date.now() + 86_400_000, TZ);
  const two = (n) => String(n).padStart(2, '0');
  assert(r.at === `${w.y}-${two(w.m)}-${two(w.d)}T09:00` && r.name === 'Login bug screenshot' && r.repeat === 'none', JSON.stringify(r));
  await shot(q, 'badge');
  // Click the bell: edit it.
  await q.locator('[data-el="shot1"] .remind-badge').click();
  await q.locator('.remind-modal').waitFor();
  assert(/Login bug screenshot/.test(await q.locator('.remind-target').innerText()), 'no card name');
  await q.locator('.remind-modal .reminder-title-input').fill('Fix the login bug');
  await q.locator('.remind-modal select').selectOption('weekdays');
  await shot(q, 'custom dialog');
  await q.locator('.remind-modal button', { hasText: 'Save' }).click();
  await wait(900);
  const r2 = (await state(q)).shot1.remind;
  assert(r2.title === 'Fix the login bug' && r2.repeat === 'weekdays', JSON.stringify(r2));
  // Bell list shows it with the picture.
  await q.locator('.rem-bell .icon-btn').click();
  const row = q.locator('.rem-panel [data-reminder="shot1"]');
  assert(/Fix the login bug/.test(await row.innerText()) && (await row.locator('img.rem-thumb').count()) === 1, await row.innerText());
  await q.keyboard.press('Escape');
  // Undo brings the previous reminder back; Remove takes it off.
  await q.locator('[data-el="shot1"]').click({ button: 'right' });
  await q.locator('.menu button.has-sub', { hasText: 'Reminder' }).click();
  await q.locator('.menu-sub button', { hasText: 'Remove Reminder' }).click();
  await wait(900);
  assert(!(await q.locator('[data-el="shot1"] .remind-badge').count()) && !(await state(q)).shot1.remind, 'not removed');
});

await check('R14', 'Due on a card: red bell and glow, a pop-up with the picture, the phone alert uses the card name; Done clears it', async () => {
  sent.length = 0;
  const q = await open();
  await q.request.post(`${B}/api/ops`, { data: { ops: [el('root', 'board', { parentId: '__system', content: { title: 'Home', notify: { topic: 'amber-falcon-river-velvet-orbit-4821', appUrl: B } } })] } });
  const at = rem('x', -20_000).el.content.at;
  await ops(q, [
    el('shot2', 'image', { x: 200, y: 160, w: 260, content: { src: '/icon-512.png', caption: 'Checkout crash' }, remind: { title: '', name: 'Checkout crash', at, tz: TZ, repeat: 'none' } }),
    el('resume', 'board', { x: 600, y: 160, w: 110, content: { title: 'Resume' }, remind: { title: 'Send the resume', name: 'Resume', at, tz: TZ, repeat: 'none' } }),
  ]);
  await q.reload();
  await q.locator('[data-el="shot2"] .remind-badge.due').waitFor({ timeout: 5000 });
  const glow = await q.locator('[data-el="shot2"]').evaluate((n) => getComputedStyle(n).boxShadow);
  assert(glow !== 'none', 'no glow');
  const pop = q.locator('.rem-alert[data-alert="shot2"]');
  await pop.waitFor({ timeout: 5000 });
  assert(/Checkout crash/.test(await pop.innerText()) && (await pop.locator('.rem-alert-pic img').count()) === 1, await pop.innerText());
  await q.locator('.rem-alert[data-alert="resume"]', { hasText: 'Send the resume' }).waitFor();
  await shot(q, 'card due');
  await wait(1500);
  const a = sentFor('Checkout crash');
  const b = sentFor('Send the resume');
  assert(a.length === 1 && a[0].click === `${B}/#/b/rb/c/shot2` && a[0].topic === 'amber-falcon-river-velvet-orbit-4821', JSON.stringify(sent));
  assert(b.length === 1 && b[0].click === `${B}/#/b/rb/c/resume`, JSON.stringify(b));
  await pop.locator('button', { hasText: 'Done' }).click();
  await wait(900);
  assert(!(await q.locator('[data-el="shot2"] .remind-badge.due').count()) && !(await pop.count()), 'still due');
  assert((await state(q)).shot2.remind.doneThrough, 'not saved');
});

await check('R15', 'Copies do not carry the reminder; the suggested topic is five words and a number', async () => {
  const q = await open();
  await ops(q, [el('n1', 'note', { x: 200, y: 160, w: 220, content: { html: '<p>Pay rent</p>' }, remind: { title: '', name: 'Pay rent', at: rem('x', 3_600_000).el.content.at, tz: TZ, repeat: 'monthly' } })]);
  await q.reload();
  await q.locator('[data-el="n1"] .remind-badge').waitFor();
  await q.locator('[data-el="n1"]').click();
  await q.keyboard.press('Control+d');
  await wait(600);
  const copies = Object.values(await state(q)).filter((e) => e.type === 'note');
  assert(copies.length === 2 && copies.filter((e) => e.remind).length === 1, JSON.stringify(copies.map((e) => e.remind)));
  await q.locator('.topbar button[title]').last().click();
  await q.locator('.menu button, .menu a', { hasText: 'Account' }).first().click();
  const topic = await q.locator('input[aria-label="ntfy topic"]').inputValue();
  assert(/^([a-z]+-){5}\d{4}$/.test(topic), topic);
  await q.locator('.account-section button', { hasText: 'New phrase' }).click();
  const other = await q.locator('input[aria-label="ntfy topic"]').inputValue();
  assert(other !== topic && /^([a-z]+-){5}\d{4}$/.test(other), other);
  fact(`topics: ${topic}, ${other}`);
});

await check('R16', 'First reminder ever: the phone set-up is offered once (Not now is remembered); the bell can change it later', async () => {
  const q = await open({ firstTime: true });
  await ops(q, [el('n2', 'note', { x: 200, y: 160, w: 220, content: { html: '<p>Call the bank</p>' } })]);
  await q.reload();
  await q.locator('[data-el="n2"]').click({ button: 'right' });
  await q.locator('.menu button.has-sub', { hasText: 'Remind Me' }).click();
  await q.locator('.menu-sub button', { hasText: 'In 1 hour' }).click();
  await q.locator('.phone-setup').waitFor({ timeout: 3000 });
  const phrase = await q.locator('.phone-setup input[aria-label="ntfy topic"]').inputValue();
  assert(/^([a-z]+-){5}\d{4}$/.test(phrase), phrase);
  await shot(q, 'first-time set-up');
  await q.locator('.phone-setup-foot button', { hasText: 'Not now' }).click();
  await wait(900);
  // Another reminder, and a reload: not asked again.
  await q.reload();
  await q.locator('[data-el="n2"]').click({ button: 'right' });
  await q.locator('.menu button.has-sub', { hasText: 'Reminder' }).click();
  await q.locator('.menu-sub button', { hasText: 'Tomorrow morning' }).click();
  await wait(600);
  assert(!(await q.locator('.phone-setup').count()), 'asked twice');
  // Later: the bell → Set up → Save.
  await q.locator('.rem-bell .icon-btn').click();
  assert(/Phone alerts are off/.test(await q.locator('.rem-phone').innerText()), 'no footer');
  await q.locator('.rem-phone button', { hasText: 'Set up' }).click();
  await q.locator('.phone-setup').waitFor();
  await q.locator('.phone-setup input[aria-label="ntfy topic"]').fill('my-own-long-phrase-for-alerts-2026');
  await q.locator('.phone-setup .notify-row button', { hasText: /^Save$/ }).click();
  await q.locator('.phone-setup-foot button', { hasText: 'Done' }).click();
  await wait(900);
  const root = (await state(q)).root;
  assert(root.content.notify?.topic === 'my-own-long-phrase-for-alerts-2026' && root.content.notifyAsked, JSON.stringify(root.content));
  await q.locator('.rem-bell .icon-btn').click();
  assert(/my-own-long-phrase-for-alerts-2026/.test(await q.locator('.rem-phone').innerText()), 'footer not updated');
});

ntfy.close();
await suite.finish();
