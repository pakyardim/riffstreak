# ESLint Configuration for TypeScript Projects

This project uses ESLint with TypeScript support for code quality and consistency.

## 📋 Overview

The ESLint configuration is set up with:

- **TypeScript-first** approach with type-aware linting
- **Nx monorepo** integration
- **React/TSX** specific rules
- **NestJS** backend rules
- **Automated code quality** checks

## 🚀 Quick Start

### Run Linting

```bash
# Lint all projects
pnpm lint

# Lint and auto-fix issues
pnpm lint:fix

# Lint only affected projects (based on git changes)
pnpm lint:affected

# Lint with zero warnings allowed (CI mode)
pnpm lint:check
```

## 📦 Installed Packages

The following ESLint-related packages are installed:

- `eslint` - Core ESLint engine
- `typescript-eslint` - TypeScript parser and rules
- `@eslint/js` - JavaScript recommended rules
- `@nx/eslint` - Nx integration
- `@nx/eslint-plugin` - Nx-specific rules
- `eslint-config-prettier` - Prettier compatibility

## 🔧 Configuration Structure

### Main Config File: `eslint.config.mjs`

The configuration uses the new **flat config format** (ESLint 9+) with the following sections:

#### 1. **TypeScript Rules**

- Type-aware linting with project references
- Strict type checking for async operations
- Naming conventions for interfaces, types, and enums
- Consistent import styles (prefer type imports)

#### 2. **React/TSX Rules**

- Relaxed rules for React components
- No need for explicit return types in components
- Modern React (no need to import React)

#### 3. **NestJS Rules**

- Strict return types for services and controllers
- Promise handling enforcement
- API boundary type safety

#### 4. **Test Files**

- Relaxed rules for test files
- Allow `any` types in tests
- No explicit return types required

#### 5. **Nx Module Boundaries**

- Enforce proper dependency management
- Buildable library constraints

## 📝 Key Rules Explained

### TypeScript-Specific

| Rule                                               | Level | Description                                |
| -------------------------------------------------- | ----- | ------------------------------------------ |
| `@typescript-eslint/no-explicit-any`               | warn  | Discourage `any` type usage                |
| `@typescript-eslint/no-unused-vars`                | error | Catch unused variables (ignore `_` prefix) |
| `@typescript-eslint/no-floating-promises`          | error | Ensure promises are handled                |
| `@typescript-eslint/await-thenable`                | error | Only await promises                        |
| `@typescript-eslint/consistent-type-imports`       | warn  | Use `import type` for types                |
| `@typescript-eslint/explicit-function-return-type` | warn  | Require return types (with exceptions)     |

### Code Quality

| Rule           | Level | Description                            |
| -------------- | ----- | -------------------------------------- |
| `no-console`   | warn  | Warn on console.log (allow warn/error) |
| `prefer-const` | error | Use const when possible                |
| `no-var`       | error | No var declarations                    |
| `eqeqeq`       | error | Require === and !==                    |
| `curly`        | error | Require curly braces                   |

### Naming Conventions

- **Interfaces**: PascalCase (no `I` prefix)
- **Type Aliases**: PascalCase
- **Enums**: PascalCase

## 🎯 File-Specific Configurations

### TypeScript Files (`**/*.ts`, `**/*.tsx`)

- Full type-aware linting enabled
- Strict async/await rules
- Explicit return types encouraged

### React Components (`**/*.tsx`)

- No explicit return types required
- Modern React imports (no React import needed)

### NestJS Files (`**/api-*/**/*.ts`, `**/*.service.ts`, `**/*.controller.ts`)

- **Strict** return types required
- Promise handling enforced
- Module boundary types required

### Test Files (`**/*.spec.ts`, `**/*.test.ts`)

- Relaxed rules for testing
- `any` types allowed
- No return type requirements

## 🔍 Type-Aware Linting

The configuration enables type-aware linting by referencing your TypeScript project files:

```javascript
parserOptions: {
  project: [
    './tsconfig.base.json',
    './apps/*/tsconfig.json',
    './libs/*/tsconfig.json'
  ],
}
```

This allows ESLint to:

- Understand your type definitions
- Catch type-related errors
- Enforce async/await patterns
- Validate promise handling

## 🚫 Ignored Files

The following are automatically ignored (see `.eslintignore`):

- `node_modules/`
- `dist/`, `out-tsc/`, `build/`
- `.nx/`, `tmp/`
- Coverage reports
- Generated files
- Config files (unless explicitly included)

## 💡 Best Practices

### 1. **Use Type Imports**

```typescript
// ✅ Good
import { type User } from './types';

// ❌ Avoid
import { User } from './types';
```

### 2. **Handle Promises**

```typescript
// ✅ Good
await someAsyncFunction();
void someAsyncFunction(); // If intentionally not awaited

// ❌ Avoid
someAsyncFunction(); // Floating promise
```

### 3. **Explicit Return Types**

```typescript
// ✅ Good
function getUser(): Promise<User> {
  return fetchUser();
}

// ⚠️ Warning (but allowed in some contexts)
function getUser() {
  return fetchUser();
}
```

### 4. **Avoid `any`**

```typescript
// ✅ Good
function process(data: unknown): void {
  // Type guard here
}

// ⚠️ Warning
function process(data: any): void {
  // ...
}
```

### 5. **Use Underscore for Unused Variables**

```typescript
// ✅ Good
function handler(_req: Request, res: Response): void {
  res.send('OK');
}

// ❌ Error
function handler(req: Request, res: Response): void {
  res.send('OK');
}
```

## 🔄 Integration with CI/CD

Add to your CI pipeline:

```yaml
# Example GitHub Actions
- name: Lint
  run: pnpm lint:check
```

This will fail the build if there are any linting errors or warnings.

## 🛠️ Customization

To customize rules for your project:

1. Open `eslint.config.mjs`
2. Find the relevant configuration block
3. Add or modify rules in the `rules` object

Example:

```javascript
{
  files: ['**/*.ts'],
  rules: {
    '@typescript-eslint/no-explicit-any': 'error', // Make it stricter
    'no-console': 'off', // Allow console.log
  },
}
```

## 📚 Resources

- [ESLint Documentation](https://eslint.org/)
- [typescript-eslint](https://typescript-eslint.io/)
- [Nx ESLint Plugin](https://nx.dev/nx-api/eslint)
- [ESLint Flat Config](https://eslint.org/docs/latest/use/configure/configuration-files)

## 🐛 Troubleshooting

### "Parsing error: Cannot read file"

- Ensure all `tsconfig.json` files are valid
- Check that the paths in `parserOptions.project` are correct

### "Rule requires type information"

- Make sure type-aware linting is enabled
- Verify `parserOptions.project` includes your files

### Slow linting

- Type-aware linting can be slower
- Consider using `lint:affected` for incremental checks
- Use caching with Nx: `nx run-many -t lint --all --skip-nx-cache=false`

## 📄 License

This configuration is part of the RiffStreak project.
