# Canvas Notes

Yash's personal project. Keep its notes, decisions and parked items in this repo
(`docs/parked.md` for anything set aside), never in any work notes or work repos.

- Node 24: `export PATH=$HOME/.config/nvm/versions/node/v24.18.0/bin:$PATH`.
- Runs on port 5180 from `dist/` as the systemd user service `canvasnotes`
  (`tools/canvasnotes.service`); after `npm run build`, `systemctl --user restart canvasnotes`.
- Tests: `npm run test:<suite>` (see README "Checking it"). Run them from a scratch copy,
  not the live folder.

## Git (personal account only)
- Commit and push only with this repo's own git identity (Yash's personal GitHub account,
  set in the repo's local git config) through the `github-personal` remote. Never use or
  mix in a work identity, work remotes or work notes.
- The repo takes outside contributions: never commit to `main`. Each piece of work goes
  on its own branch (`feature/…`, `fix/…`); it reaches `main` through a pull request.
- New idea: `git fetch origin`, then branch from the fresh `origin/main`.
- When Yash says "push": `git fetch origin`, merge `origin/main` into the branch (fix
  conflicts, rebuild, rerun the tests), then push the branch and open or update its PR.
- Don't push unless Yash asks.
