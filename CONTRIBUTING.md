# Contributing to Bower

> Like a bowerbird curating its collection — Bower captures design inspiration, extracts style DNA with AI, and weaves it into reusable code components. Local-first, agent-ready.

## Branch Management (Trunk-Based Development)

This repository uses **Trunk-Based Development** for fast iteration and clean automated GitHub Releases (replacing the legacy two-branch Git Flow setup).

### Trunk & Short-Lived Branches

| Branch | Purpose | Lifetime |
|--------|---------|----------|
| `main` | Always-buildable primary trunk (`CI` protected) | Permanent |
| `feat/<name>` | Short-lived feature branch off `main` | Merged & deleted |
| `fix/<name>` | Short-lived bugfix branch off `main` | Merged & deleted |
| `chore/<name>` | Tooling, dependency, or CI maintenance | Merged & deleted |
| `docs/<name>` | Documentation updates | Merged & deleted |

---

## Development Workflow

### Starting a new change

```bash
git checkout main
git pull origin main
git checkout -b feat/ai-style-extraction
```

Keep branches small and focused, verify tests and builds locally, then open a Pull Request into `main`. Every PR runs `.github/workflows/ci.yml` (FastAPI `pytest`, Next.js `lint`/`tsc`/`build`, and Windows `Bower.exe` staging check).

### Publishing a Release (GitHub Releases)

Releases are automated via `.github/workflows/release.yml`:

```bash
git checkout main
git pull origin main
git tag v0.2.0
git push origin v0.2.0
```

Pushing a `v*` tag triggers a Windows CI runner that:
1. Runs backend tests and frontend typechecks
2. Runs `node scripts/build-release.mjs --with-pyinstaller` to build the Next.js standalone server, freeze the FastAPI backend into `bower-server.exe` via PyInstaller, and package the standalone Electron desktop app via `electron-builder`
3. Publishes `Bower-Setup-Windows-x64-v*.exe`, `Bower-Portable-Windows-x64-v*.zip`, and `bower-extension-chrome-edge-v*.zip` directly to **GitHub Releases**

---

## Commit Message Convention

Follow the [Conventional Commits](https://www.conventionalcommits.org/) specification:

```
<type>(<scope>): <short description>

[optional body]
```

**Types:** `feat`, `fix`, `docs`, `style`, `refactor`, `test`, `chore`, `ci`

**Examples:**
```
feat(ai): add color palette extraction from uploaded images
fix(desktop): prevent console flash when launching Bower.exe
ci(release): automate Windows Inno Setup builds on v* tags
docs(contributing): adopt trunk-based development workflow
```

---

## Pull Request Guidelines

- Target `main` with short-lived feature/fix branches
- Keep PRs focused — one feature or fix per PR
- Ensure CI passes (`pytest`, `tsc --noEmit`, `build`, and Electron/PyInstaller packaging check)
- At least **one approving review** is required before merging
- Delete the short-lived branch after merging
