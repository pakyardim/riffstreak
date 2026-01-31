# Pre-commit Hook Configuration

This guide shows you how to set up automatic ESLint checking before commits.

## Option 1: Using Husky (Recommended)

### Install Husky and lint-staged

```bash
pnpm add -D husky lint-staged
```

### Initialize Husky

```bash
npx husky init
```

### Configure lint-staged

Add to `package.json`:

```json
{
  "lint-staged": {
    "*.{ts,tsx}": ["eslint --fix", "prettier --write"],
    "*.{js,jsx}": ["eslint --fix", "prettier --write"]
  }
}
```

### Add pre-commit hook

Create `.husky/pre-commit`:

```bash
#!/usr/bin/env sh
. "$(dirname -- "$0")/_/husky.sh"

npx lint-staged
```

### Make it executable

```bash
chmod +x .husky/pre-commit
```

## Option 2: Manual Git Hook

Create `.git/hooks/pre-commit`:

```bash
#!/bin/sh

echo "Running ESLint on staged files..."

# Get list of staged TypeScript files
STAGED_FILES=$(git diff --cached --name-only --diff-filter=ACM | grep -E '\.(ts|tsx)$')

if [ -z "$STAGED_FILES" ]; then
  echo "No TypeScript files to lint"
  exit 0
fi

# Run ESLint on staged files
echo "$STAGED_FILES" | xargs npx eslint --max-warnings=0

ESLINT_EXIT=$?

# Check ESLint exit code
if [ $ESLINT_EXIT -ne 0 ]; then
  echo ""
  echo "❌ ESLint failed. Please fix the errors before committing."
  echo "💡 Tip: Run 'pnpm lint:fix' to auto-fix some issues"
  exit 1
fi

echo "✅ ESLint passed!"
exit 0
```

Make it executable:

```bash
chmod +x .git/hooks/pre-commit
```

## Option 3: Using Nx

Nx has built-in support for affected linting:

Add to `nx.json`:

```json
{
  "targetDefaults": {
    "lint": {
      "cache": true,
      "dependsOn": ["^lint"]
    }
  }
}
```

Then use:

```bash
# Only lint affected projects
nx affected -t lint
```

## Bypassing Pre-commit Hooks

If you need to commit without running hooks (not recommended):

```bash
git commit --no-verify -m "Your message"
```

## Recommended Setup

For this project, we recommend **Option 1 (Husky + lint-staged)** because:

1. ✅ Only lints staged files (faster)
2. ✅ Auto-fixes issues when possible
3. ✅ Works with Prettier
4. ✅ Easy to configure
5. ✅ Team-wide consistency

## CI/CD Integration

Add to your CI pipeline (e.g., GitHub Actions):

```yaml
name: Lint

on: [push, pull_request]

jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - uses: pnpm/action-setup@v2
      - uses: actions/setup-node@v3
        with:
          node-version: '20'
          cache: 'pnpm'
      - run: pnpm install
      - run: pnpm lint:check
```

## Testing Your Setup

1. Make a change to a TypeScript file
2. Stage the file: `git add file.ts`
3. Try to commit: `git commit -m "test"`
4. The pre-commit hook should run automatically

## Troubleshooting

### Hook not running?

```bash
# Check if hook is executable
ls -la .git/hooks/pre-commit

# Make it executable
chmod +x .git/hooks/pre-commit
```

### Husky not working?

```bash
# Reinstall husky
pnpm add -D husky
npx husky init
```

### Want to skip for one commit?

```bash
git commit --no-verify -m "Emergency fix"
```
