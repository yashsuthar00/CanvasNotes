# Canvas Notes

[![Featured on Made with REA](https://madewithrea.com/badges/featured.svg)](https://madewithrea.com/builds/canvas-notes-self-hosted-milanote-style-board-app-features-mapped-with)

A self-hosted visual notes app in the style of Milanote. Put notes,
headings, to-do lists, tables, sketches, documents, images, files, links,
videos, maps, voice recordings and colour swatches anywhere on an endless board. Group them in
columns, connect them with arrows, label them, and put boards inside boards.
It works on a laptop, an iPad and a phone.

Everyone who uses it signs up with an email and password and gets their own
boards; nobody can see anyone else's. Data stays on your server: notes are kept
in a SQLite file and uploads in a folder, both under `data/`.

`docs/feature-parity.md` compares every Milanote feature (taken from its UI
strings with REA) against what's built here. `docs/rea-findings.md` explains how
the data model was studied.

## Run it locally

Needs Node.js 22.13 or newer (it uses the built-in `node:sqlite`). The repo's
`.nvmrc` pins Node 24.

```bash
npm install
npm run build
npm start            # http://127.0.0.1:5180
```

For development with hot reload: `npm run dev` (same port; Vite runs inside the server).

`npm start` and `npm run dev` read a `.env` file in the project folder if there is
one (it's git-ignored). To open it from your phone or iPad on the same Wi-Fi:

```bash
printf 'HOST=0.0.0.0\nCANVASNOTES_SIGNUPS=closed\n' > .env
npm start            # prints the http://<ip>:5180 addresses to open
```

The first visit shows the sign-in page: choose **Create account**. With
`CANVASNOTES_SIGNUPS=closed` that first account is still allowed (it's yours),
and nobody else on the network can make one.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `5180` | Port to listen on |
| `HOST` | `127.0.0.1` | `0.0.0.0` to accept connections from other devices |
| `DATA_DIR` | `./data` | Where the database and uploads live |
| `CANVASNOTES_SIGNUPS` | `open` | `closed` stops new accounts (the very first one is always allowed) |
| `CANVASNOTES_INVITE_CODE` | unset | If set, new accounts need this code (except the first) |
| `CANVASNOTES_QUOTA_MB` | `1024` | Upload space per account |
| `CANVASNOTES_DATA_MB` | `200` | Space for cards (notes, boards…) per account |
| `CANVASNOTES_FILE_GRACE_MIN` | `30` | Minutes an upload no card uses any more is kept before it's deleted |
| `CANVASNOTES_TRUST_PROXY` | unset | `1` behind a reverse proxy (Caddy, nginx), so rate limits see the real client IP |
| `ANTHROPIC_API_KEY` | unset | Optional. Turns on **AI Ideas** (brainstorm cards with Claude) |

The interface language (English, Español, Français, Português, Deutsch,
Italiano, Nederlands, Polski, Русский, 日本語, 中文, 한국어), number and date
formats, the default currency and 12/24-hour time are set per device in
**Settings → Localization**.

## Host it (for phone, iPad and laptop)

1. **Run it on a server** (a VPS, a home server or a Raspberry Pi):

   ```bash
   echo 'CANVASNOTES_SIGNUPS=open' > .env   # or closed / an invite code, see above
   mkdir -p data                 # must be writable by uid 1000 (the container's user)
   docker compose up -d          # data is kept in ./data
   ```

   The container only listens on `127.0.0.1:5180`, for the HTTPS proxy in step 2.
   Without Docker: `CANVASNOTES_TRUST_PROXY=1 npm start` behind the same proxy,
   kept running with systemd or pm2.

2. **Put HTTPS in front of it.** The session cookie is marked `Secure` behind
   HTTPS. Never type the password over plain HTTP on the internet. With
   [Caddy](https://caddyserver.com), which gets certificates automatically:

   ```
   notes.example.com {
       reverse_proxy 127.0.0.1:5180
   }
   ```

   Serve it at the root of a domain or subdomain, not under a sub-path. For
   private access without a public domain, Tailscale works too: it gives you
   HTTPS on your own devices.

3. **On iPhone or iPad**, open the site in Safari, then Share → *Add to Home
   Screen*. It opens full screen like an app and stays signed in for a year.
   On Android, use Chrome → *Install app*.

### Accounts

- Passwords are hashed with scrypt. Signing in sets an HttpOnly, SameSite cookie
  that lasts a year; the server keeps only a hash of it, and signing out ends it
  on the server too.
- **⋯ → Account** changes your name or password (other devices are signed out)
  or deletes the account with everything in it.
- Ten wrong passwords in 15 minutes block that email, and that IP, for a while.
- Each account's uploads are private: a file loads only for its owner, or for
  anyone when it's on a published board. Uploaded HTML, SVG and other active
  files download inside a sandbox instead of opening as the site.
- Note content is cleaned before it's shown, and a Content-Security-Policy only
  lets the app run its own scripts. Requests that change data must come from
  the app's own pages. Link previews can't reach private network addresses.
- Deleting really deletes: once no card of the account uses an uploaded file
  any more (cards in the Trash still count as using it), the file is deleted
  after `CANVASNOTES_FILE_GRACE_MIN` minutes, so Undo right after a delete still
  works. The space comes back to the account, and the file leaves the disk once
  no other account uploaded the same file. **⋯ → Account** shows the space used.
- Limits: 5 MB per card, `CANVASNOTES_DATA_MB` (200) of cards per account,
  `CANVASNOTES_QUOTA_MB` (1024) of uploads per account.
- There's no email service, so a forgotten password is reset on the server:
  `node server/admin.mjs reset-password <email> <new password>`
  (`node server/admin.mjs list` shows the accounts). Use the same `DATA_DIR`.
- Upgrading from a version without accounts: the database is backed up to
  `data/canvasnotes-before-accounts-<time>.db`, and the first account created
  gets all the existing boards and files. `CANVASNOTES_PASSWORD` is no longer used.

Back up by copying `data/`, or use **⋯ → Export backup** for one JSON file.
**Import backup** can merge that file in or replace everything.

## Using it

**Laptop.** Double-click the board for a note. Drag tools in from the left, or
click one to drop it in the middle of the view. Scroll or hold space and drag to
move around. Ctrl + scroll zooms. Drag on empty space to select several cards.
Right-click anything for its menu. `?` lists every shortcut.

**iPad and phone.**
- Double-tap the board to write a note.
- Tap a tool (along the bottom on a phone) to add it.
- Pinch to zoom. Drag with one finger to move around.
- Press and hold a card, then drag, to move it. Hold it still to open its menu.
- Press and hold empty space, then drag, to select several cards.
- Selected cards get an action bar: Edit, Duplicate, More, Delete.

**Cards.**
- Notes support Markdown shortcuts (`# `, `## `, `* `, `1. `, `[] `, `> `,
  `! ` for a callout, ```` ``` ````, `---`), text colours, highlights,
  alignment, and links to other boards.
- To-do lists have indent levels (Tab) and due dates.
- Tables calculate formulas like `=SUM(B2:B9)` and `=IF(C2>10,"big","small")`.
- Paste or drop links, images and files straight onto the board. YouTube,
  Vimeo, Spotify, SoundCloud and Google Maps links become players and maps.

- **Voice notes**: drag *Voice* from the toolbar next to a picture and talk; it
  records from the moment you drop it. Stop saves it on the board. Or point at the spot
  and press **R**: it records there, **R** again stops and saves, **P** pauses or
  resumes, **Shift R** discards. Click the bars
  to jump, `1×` changes the speed, Enter plays the selected one. Recording needs
  `https` or `localhost` (browsers block the microphone on plain `http`
  addresses such as a phone on the Wi-Fi; there you can upload audio instead).

**Organising.**
- **Move around** with the arrow keys when nothing is selected (Shift goes faster); with cards selected they nudge the cards instead.
- **Lost in empty space?** Arrows on the board's edges point to every group of cards off screen; click or tap one to fly there. Groups that lie in nearly the same direction share an arrow (with a count) until you get closer. **N** jumps to the next group of cards, **Shift N** to the previous one.
- **Select / Move switch** (bottom left of the board, or **V** / **H**): in Move mode dragging anywhere, even on a card, only moves the view; nothing can be selected, edited, moved or opened by accident. It stays on until you switch back or pick a tool.
- **Group** (right-click → *Group*, or **Ctrl G**): the selected cards stay exactly
  where they are, but from then on clicking one selects all of them, so they move,
  copy and delete together (a dashed frame shows the group). **Ctrl-click** picks
  one card inside it; **Ctrl Shift G** ungroups.
- **Reminders**: drag *Reminder* from the toolbar, type what to do, pick a time and
  how often (once, every day, weekdays, week or month). When it's due the card turns
  red, rings and pops up at the top right while the app is open (a quieter
  "coming up" pop-up 5 minutes before); *Done*, snooze it (5 min, 1 hour,
  tomorrow 9:00) or *Dismiss* the pop-up. The bell in the top bar lists what's due
  and coming up on every board. The system notification has Done and Snooze
  buttons too. The calendar button opens it as a Google Calendar event;
  right-click → *Download for Any Calendar (.ics)* for Apple or Outlook.
- **Remind me about a card**: right-click any card (a screenshot, voice note, file,
  a board like *Resume*…) → *Remind Me* → in 1 hour, this evening, tomorrow morning,
  next Monday or *Custom…* (time, repeat, what to do). The card gets a bell with the
  time and glows red when it's due; the pop-up shows its picture. Click the bell to
  change or remove it. Copies of the card don't carry the reminder.
- **Reminders on your phone**: install the free [ntfy](https://ntfy.sh) app,
  subscribe to the topic shown in *Account → Reminders on your phone*, and Save. The
  suggested topic is five random words and a number (e.g. `amber-falcon-river-velvet-orbit-4821`):
  easy to remember, impossible to guess; *New phrase* makes another.
  The first time you set a reminder, Canvas Notes offers this set-up once; change it
  any time from the bell (*Phone alerts → Change*) or *Account*. The
  server sends each due reminder there, even with every tab closed; ones that came
  due while it was off arrive as "Missed" when it starts again. Anyone who knows the
  topic can read them, so keep the random one. `CANVASNOTES_NTFY_URL` points it at
  your own ntfy server.
- **Split view** (the split icon in the top bar, or **Ctrl \\**): adds a pane beside
  the others showing Home, the full board; double-click any board card to open it
  there (or click the pane's title for a searchable list of every board). Open as
  many panes as you like, even the same board twice; each keeps its own pan and zoom. The outlined
  pane is the active one (the toolbar, keys and menus act on it); click a pane, or
  **Alt 1–9**, to switch. The fill button in a pane's header (or a double-click on
  the header, or **Ctrl Alt Enter**) shows only that pane; the same again brings the
  others back. The pane's title opens another board there; ✕ (or **Ctrl Alt W**)
  closes it. Drag cards from one pane to another: **Shift** moves them, **Ctrl**
  copies, **Ctrl Shift** links (synced copies; a board becomes a shortcut), and with
  no key held a menu asks (*Move here*, *Copy here*, *Link here*, *Cancel*). They
  land where you drop them, or inside a board card you drop them on. A board moved to
  the Trash while open in a pane sends that pane Home. Files and links dragged in from outside go to the pane
  they're dropped on. The layout comes back after a reload; on a phone panes stack.
- **Unsorted** (`U`) is a holding area for each board.
- **Templates**: right-click a board → *Convert to Template*.
- **Labels**: right-click → *Labels…*, then filter search by label.
- **Export**: the download icon → PNG, PDF, Markdown, Word, or a ZIP of all
  files.
- **Presentation mode**: Ctrl Shift P, then the arrow keys.
- **Quick notes**: the inbox icon in the top bar. One holding area shared by every board, handy from your phone.
- **Locked boards**: right-click a board → *Lock Board…*. The first time you choose a
  6-digit PIN; it opens every board you lock. While locked, nothing inside is sent to
  the browser: not in search, backups or files, and phone reminders only say "Reminder
  on a locked board". Boards lock again after 5 minutes without activity, when the
  browser closes, or at once with **Ctrl Shift L** (or the open padlock in the top bar).
  *Forgot PIN?* resets it with your account password (5 wrong tries, then a 15-minute wait;
  the same for the PIN). A board locked with its own password
  in an older version keeps it. The lock stops someone at your signed-in browser;
  notes are not encrypted on the server's disk.
- **Share read-only**: right-click a board → *Publish Read-only Link*. Anyone with the link can view it without signing in. *Unpublish* turns it off.
- **Synced copies**: right-click a card → *Create Synced Copy*. Editing one updates the others.

## Checking it

`npm run test:parity` drives the real app in headless Chrome and checks every
feature in `docs/feature-parity.md` (104 checks, about 4 minutes), including touch
gestures in a phone-sized touch context. It signs up a fresh account first. Start
a server with an empty `DATA_DIR` first, for example `DATA_DIR=/tmp/cn-test npm start`.

`npm run test:accounts` checks sign-up, sign-in, sessions, account settings and
that accounts can't see or change each other's data (28 checks, about 40 seconds).

`npm run test:security` tries the attacks one account or a stranger could make:
script hidden in notes, uploaded pages, `javascript:` links, cross-site requests,
framing, path traversal, injection, oversized requests, server-side requests to
private addresses, session tricks, and checks the headers and `npm audit`
(21 checks, about a minute).

`npm run test:responsive` measures the sign-in, account and public-board screens
at 16 phone, tablet and desktop sizes: nothing scrolls sideways or is cut off,
dialogs can be scrolled to their last button, touch targets are at least 40px
(7 checks, about a minute).

`npm run test:areas` checks the edge arrows that lead back to content and the
N / Shift N jumps: arrows hide on content, merge from far away and split up
close, fly to their cards on click or tap (also at phone size), and panning
stays at 60 frames a second (7 checks, about 15 seconds).

`npm run test:move` checks the Select / Move switch: in Move mode drags pan
even on cards, and clicks, double-clicks, right-clicks, editing keys, paste
and drops change nothing on the server; arrows, N, zoom and the edge arrows
still work; it survives a reload; phones pan with one finger (8 checks, about
15 seconds).

`npm run test:paste` checks that pasted images, text, links, files and cards
land centred on the pointer at every zoom (7 checks, about 15 seconds).

`npm run test:voice` records voice notes through Chrome's fake microphone: drop
and record, play, seek, undo and redo, deleting mid-recording, a blocked
microphone, a failed upload, published boards (17 checks, about a minute and a half).

`npm run test:group` checks Group: cards keep their places, move, copy and
delete together, keep their stacking order, Ctrl-click picks one, ungroup,
undo, a reload, phones (8 checks, about 20 seconds).

`npm run test:reminders` checks reminders against a fake ntfy server: the form,
ringing, Done, snooze, phone alerts sent once, "Missed" after a restart, Google
Calendar and .ics, the bell and pop-ups, system notification buttons, phones and
published boards, reminders on any card, the first-time phone set-up (16 checks, about 50 seconds).

`npm run test:split` checks split view: the Split button opening Home as a board,
the board list, the
same board twice with separate zoom, filling the window with one pane and back,
Shift-drag moving, Ctrl-drag copying and the Move / Copy / Link menu between
panes, files dropped from outside, the layout after a reload, and stacked panes
on a phone, dropping into a board card, a trashed board's pane going Home
(11 checks, about 15 seconds).

`npm run test:locks` checks locked boards: choosing, changing and resetting the PIN,
the lock screen, locking by button, by itself and across tabs, that nothing inside
leaks or can be changed while locked (export, files, ZIP, import, search, undo,
reminders, forged cookies), and that no edit is lost when a board locks
(18 checks, about 35 seconds).

These ten start their own servers (ports 5192–5220), so nothing needs to be
running. With `EVIDENCE_DIR=<folder>` they also keep screenshots and a JSON
report there.

Both need Node 22.13 or newer, like the server, and use the system Chrome; set
`CHROME_PATH` if yours is elsewhere, and `CANVASNOTES_URL` for another address.

## How it's built

- `server/` is a dependency-free Node server: a JSON API over `node:sqlite`,
  uploads, link previews (`/api/unfurl`), a ZIP of a board's files, and
  accounts and sessions (`accounts.mjs`, sign-in page in `authPage.mjs`). Every
  query is scoped to the signed-in account (`store.mjs`). It also serves the
  built client.
- `src/` is React and TypeScript, built with Vite. TipTap is the rich-text
  editor.
  - `store.ts` holds element state, undo/redo, and debounced autosave.
  - `viewport.ts` holds per-board pan and zoom, plus the measured card rects.
  - `components/Canvas.tsx` handles every mouse and touch gesture.
  - `elements/` renders each card type. `formula.ts` is the table formula
    engine. `exporters.ts` handles board exports.
