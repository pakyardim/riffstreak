# ESLint Documentation

This folder contains all ESLint-related documentation for the RiffStreak project.

## 📚 Documentation Files

### Getting Started

- **[ESLINT_SETUP.md](./ESLINT_SETUP.md)** - **Start here!** Quick overview and setup guide

### Detailed Guides

- **[ESLINT_PROJECT_RULES.md](./ESLINT_PROJECT_RULES.md)** - Project-specific rules for API & Desktop app
- **[ESLINT.md](./ESLINT.md)** - Complete configuration reference and rule explanations
- **[ESLINT_CHEATSHEET.md](./ESLINT_CHEATSHEET.md)** - Quick fixes for common errors

### Advanced Setup

- **[PRECOMMIT_SETUP.md](./PRECOMMIT_SETUP.md)** - Setting up pre-commit hooks with ESLint

## 🚀 Quick Commands

```bash
# Lint everything
pnpm lint

# Auto-fix issues
pnpm lint:fix

# Lint only changed files
pnpm lint:affected

# Strict check (CI mode)
pnpm lint:check

# Interactive check
./scripts/eslint-check.sh
```

## 📖 Recommended Reading Order

1. **First time?** → Read `ESLINT_SETUP.md`
2. **Working on API?** → Check `ESLINT_PROJECT_RULES.md` (API section)
3. **Working on Desktop?** → Check `ESLINT_PROJECT_RULES.md` (Desktop section)
4. **Got an error?** → Look it up in `ESLINT_CHEATSHEET.md`
5. **Want to understand everything?** → Read `ESLINT.md`
6. **Setting up CI/CD?** → See `PRECOMMIT_SETUP.md`

## 🎯 Project-Specific Rules

### API (NestJS)

- No explicit return types required
- `any` type allowed
- Auto-sorted imports
- Promise functions must be async

### Desktop (React)

- Single quotes enforced
- Separate type imports
- Organized import order
- No unnecessary JSX braces

## 💡 Quick Tips

- Run `pnpm lint:fix` to auto-fix most issues
- Use `pnpm lint:affected` for faster checks
- Check the cheatsheet for common error fixes
- VS Code auto-fixes on save (if configured)

## 🔗 Related Files

- **Config:** `/eslint.config.mjs` - Main ESLint configuration
- **Script:** `/scripts/eslint-check.sh` - Interactive linting tool
- **VS Code:** `/.vscode/settings.json` - Editor integration

---

**Need help?** Start with `ESLINT_SETUP.md` or run `./scripts/eslint-check.sh`
