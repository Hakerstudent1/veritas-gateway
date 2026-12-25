# PUSH-KIT — publishing VERITAS to GitHub from your machine

The build sandbox has no GitHub credentials (no `gh`, no remotes, no token —
verified before shipping this kit, which is why the push is YOUR step, run
below, not a claimed upload). This kit is everything needed to publish in
about 30 seconds.

## 0. What you get (already true of the repo)

- All secrets scrubbed: `git grep sk-play-` returns nothing in tracked files.
- The operator play key is generated at first boot and written to
  `audit-key.txt` (gitignored — check your local `.gitignore` line exists
  after clone: `grep audit .gitignore`).
- `.env` and `db/` and `models/` are gitignored.
- LICENSE (MIT) + this kit + README with honest capability sheets.

## 1. Create the repo on github.com

- New repository → name `veritas-gateway` (or yours) → Public → do NOT
  initialize with README/.gitignore/license (the repo already has them).

## 2. Push from this machine

Run these in the project root (replace `YOURNAME`):

    cd /home/z/my-project/ai-gateway-src/ai-gateway
    # local branch is veritas-v4.2 — rename to main so the repo default is right
    git branch -m veritas-v4.2 main
    git remote add origin https://github.com/YOURNAME/veritas-gateway.git
    # ensure the final commit is in (git log --oneline -1 shows v4.6)
    git push -u origin main

If auth is requested: use a PAT (github.com → Settings → Developer settings →
Personal access tokens) as the password, or run `gh auth login` if you have
the GitHub CLI.

## 3. Post-push sanity (30 seconds, same as CI)

    git clone https://github.com/YOURNAME/veritas-gateway.git /tmp/vg && cd /tmp/vg
    npm install
    npm run dev            # boots; prints the play key path
    cat /home/z/my-project/audit-key.txt   # the operator key
    curl -s localhost:3000/health | head -c 120
    npx tsx scripts/t81-family-routing.ts   # 10/10 GREEN
    # secrets audit on the public tree:
    git grep -c "sk-play-" || echo "clean: no play keys in repo"

## 4. What the public repo claims (and does not)

Honesty is the product: the README/spec sheets state measured classes,
throughput ranges and floors, benchmark rows tagged measured/refused, and the
v4.5 family routing disclosure (real models when keys are present; disclosed
open-weight peer for the Anthropic alias — no free Claude exists anywhere).
Do not edit those statements into marketing; that is the one thing this
project is not allowed to become.
