# Canvas Notes

Yash's personal project. Keep its notes, decisions and parked items in this repo
(`docs/parked.md` for anything set aside), never in the IntervueBox vault.

- Node 24: `export PATH=$HOME/.config/nvm/versions/node/v24.18.0/bin:$PATH`.
- Runs on port 5180 from `dist/` as the systemd user service `canvasnotes`
  (`tools/canvasnotes.service`); after `npm run build`, `systemctl --user restart canvasnotes`.
- Tests: `npm run test:<suite>` (see README "Checking it"). Run them from a scratch copy,
  not the live folder.

## Git workflow (the repo takes outside contributions)
- Never commit to `main`. Each piece of work goes on its own branch with a clear name
  (`feature/…`, `fix/…`), committed as it goes; it reaches `main` through a pull request.
- When Yash says "push": `git fetch origin`, merge `origin/main` into the branch (fix any
  conflicts, rebuild and rerun the tests), then push the branch and open or update its PR.
- Don't push unless Yash asks.
