# Prettier and ESLint Integration

## Overview

This project uses both Prettier and ESLint together, with Prettier handling code formatting and ESLint handling code quality rules. The configuration ensures they work together without conflicts.

## How It Works

### 1. ESLint Configuration

The ESLint configuration ([`eslint.config.mjs`](file:///Users/emirhan/Documents/GitHub/riffstreak/eslint.config.mjs)) includes `eslint-config-prettier` as the **last** configuration in the array. This is critical because:

- `eslint-config-prettier` disables all ESLint rules that might conflict with Prettier
- It must be last so it can override any conflicting rules from other configs

```javascript
import prettierConfig from 'eslint-config-prettier';

export default [
  // ... other configs ...

  // Prettier integration - MUST be last to override conflicting rules
  prettierConfig,
];
```

### 2. Prettier Configuration

The Prettier configuration ([`.prettierrc`](file:///Users/emirhan/Documents/GitHub/riffstreak/.prettierrc)) is set to align with ESLint's stylistic preferences:

```json
{
  "singleQuote": true, // Matches ESLint @stylistic/quotes
  "semi": true, // Always use semicolons
  "trailingComma": "es5", // Trailing commas where valid in ES5
  "tabWidth": 2, // 2 spaces for indentation
  "printWidth": 100, // Max line length
  "arrowParens": "always", // Always wrap arrow function params
  "endOfLine": "lf" // Unix-style line endings
}
```

## Workflow

### Auto-formatting on Save

VS Code is configured to format on save using Prettier. The settings are in `.vscode/settings.json`:

```json
{
  "editor.defaultFormatter": "esbenp.prettier-vscode",
  "editor.formatOnSave": true,
  "editor.codeActionsOnSave": {
    "source.fixAll.eslint": "explicit"
  }
}
```

This means:

1. **On save**: Prettier formats the code
2. **Then**: ESLint auto-fixes any fixable issues
3. **Result**: Code is both formatted (Prettier) and linted (ESLint)

### Manual Commands

```bash
# Format all files with Prettier
pnpm prettier --write .

# Lint and auto-fix with ESLint
pnpm lint:fix

# Check for lint errors without fixing
pnpm lint
```

## Rule Priority

**Prettier always wins for formatting**. ESLint handles code quality, not formatting.

- ✅ **Prettier**: Handles formatting (quotes, semicolons, line breaks, etc.)
- ✅ **ESLint**: Handles code quality (unused vars, type safety, best practices)
- ❌ **No conflicts**: `eslint-config-prettier` disables ESLint formatting rules

## Common Scenarios

### Scenario 1: Single vs Double Quotes

- **Prettier**: Enforces single quotes (`.prettierrc`: `"singleQuote": true`)
- **ESLint**: Rule disabled by `eslint-config-prettier`
- **Result**: Single quotes everywhere

### Scenario 2: Semicolons

- **Prettier**: Enforces semicolons (`.prettierrc`: `"semi": true`)
- **ESLint**: Rule disabled by `eslint-config-prettier`
- **Result**: Semicolons everywhere

### Scenario 3: Line Length

- **Prettier**: Enforces 100 character max (`.prettierrc`: `"printWidth": 100`)
- **ESLint**: No conflicting rule
- **Result**: Lines wrap at 100 characters

## Installed Packages

```json
{
  "devDependencies": {
    "prettier": "~3.6.2",
    "eslint-config-prettier": "^10.0.0",
    "eslint-plugin-prettier": "5.5.5"
  }
}
```

- **prettier**: The formatter
- **eslint-config-prettier**: Disables conflicting ESLint rules
- **eslint-plugin-prettier**: (Optional) Runs Prettier as an ESLint rule

## Troubleshooting

### Prettier and ESLint disagree

If you see conflicts:

1. **Check config order**: Ensure `prettierConfig` is **last** in `eslint.config.mjs`
2. **Check VS Code settings**: Ensure Prettier is the default formatter
3. **Restart VS Code**: Sometimes needed after config changes

### Format on save not working

1. Check `.vscode/settings.json` has `"editor.formatOnSave": true`
2. Check Prettier extension is installed
3. Check file is not in `.prettierignore`

### ESLint errors after Prettier format

This shouldn't happen if configured correctly. If it does:

1. Run `pnpm lint:fix` to see which ESLint rules are conflicting
2. Check if those rules should be disabled in `eslint-config-prettier`
3. File an issue if it's a legitimate conflict

## Best Practices

1. **Let Prettier handle formatting**: Don't add ESLint rules for formatting
2. **Use ESLint for code quality**: Focus on logic, types, and best practices
3. **Keep configs in sync**: If you change Prettier config, ensure ESLint doesn't conflict
4. **Run both tools**: Use `pnpm lint:fix` before committing

## References

- [Prettier Docs](https://prettier.io/docs/en/)
- [ESLint Docs](https://eslint.org/docs/latest/)
- [eslint-config-prettier](https://github.com/prettier/eslint-config-prettier)
