# Project-Specific ESLint Rules

This document explains the custom ESLint rules configured for different parts of the RiffStreak project.

## 📁 Project Structure

The ESLint configuration is tailored for different parts of the monorepo:

1. **API (NestJS)** - Backend services (`apps/api-*`)
2. **Desktop App (React)** - Frontend application (`apps/desktop`)
3. **Shared Libraries** - Common code (`libs/*`)

## 🔧 API (NestJS) Rules

**Applies to:**

- `**/apps/api-*/**/*.ts`
- `**/libs/**/src/**/*.service.ts`
- `**/libs/**/src/**/*.controller.ts`

### Key Rules

| Rule                                                | Level | Description                                |
| --------------------------------------------------- | ----- | ------------------------------------------ |
| `@typescript-eslint/explicit-function-return-type`  | off   | No need for explicit return types          |
| `@typescript-eslint/explicit-module-boundary-types` | off   | No need for module boundary types          |
| `@typescript-eslint/no-explicit-any`                | off   | `any` type is allowed                      |
| `@typescript-eslint/no-unused-vars`                 | error | Catch unused vars (ignore rest siblings)   |
| `@typescript-eslint/no-floating-promises`           | error | Must handle promises                       |
| `@typescript-eslint/promise-function-async`         | error | Functions returning promises must be async |
| `simple-import-sort/imports`                        | error | Auto-sort imports                          |
| `simple-import-sort/exports`                        | error | Auto-sort exports                          |
| `no-return-await`                                   | off   | Allow `return await`                       |

### Example

```typescript
// ✅ Good - API code
@Injectable()
export class UserService {
  // No explicit return type needed
  async getUser(id: string) {
    return await this.prisma.user.findUnique({ where: { id } });
  }

  // any is allowed
  processData(data: any) {
    return data.value;
  }
}
```

### Import Sorting

Imports are automatically sorted:

```typescript
// ✅ Good - imports will be auto-sorted
import { Injectable } from '@nestjs/common';
import { PrismaService } from '@riffstreak/db-main';

import { CreateUserDto } from './dto/create-user.dto';
```

## 🎨 Desktop App (React) Rules

**Applies to:**

- `**/apps/desktop/**/*.ts`
- `**/apps/desktop/**/*.tsx`

### Key Rules

| Rule                                            | Level | Description                  |
| ----------------------------------------------- | ----- | ---------------------------- |
| `@typescript-eslint/consistent-type-imports`    | error | Use separate type imports    |
| `@typescript-eslint/no-unused-vars`             | warn  | Warn on unused variables     |
| `@typescript-eslint/no-empty-object-type`       | warn  | Warn on empty object types   |
| `@eslint-react/no-leaked-conditional-rendering` | warn  | Prevent leaked conditionals  |
| `@stylistic/jsx-curly-brace-presence`           | warn  | Enforce brace presence rules |
| `@stylistic/quotes`                             | warn  | Use single quotes            |
| `import/order`                                  | error | Enforce import order         |

### Example

```typescript
// ✅ Good - Desktop app code
import { useState } from 'react';

import type { User } from './types';

export function UserProfile() {
  const [user, setUser] = useState<User | null>(null);

  // Single quotes for strings
  const greeting = 'Hello';

  // No curly braces for string props
  return <div className="profile" title="User Profile">
    {user && <span>{user.name}</span>}
  </div>;
}
```

### Import Order

Imports are organized in this order:

1. **Built-in** modules (e.g., `fs`, `path`)
2. **External** modules (e.g., `react`, `react-native`)
   - `react` comes first
   - `react-native` after other externals
   - `expo**` packages after react-native
3. **Internal** modules (e.g., `@/components`)
4. **Parent/Sibling** imports (e.g., `../utils`, `./types`)
5. **Object** imports
6. **Type** imports

```typescript
// ✅ Good - properly ordered imports
import React from 'react';

import { View } from 'react-native';
import { StatusBar } from 'expo-status-bar';

import { Button } from '@/components/Button';

import { formatDate } from '../utils/date';
import { styles } from './styles';

import type { User } from './types';
```

### Stylistic Rules

#### JSX Curly Braces

```typescript
// ✅ Good
<Component title="Hello" enabled />

// ❌ Bad
<Component title={'Hello'} enabled={true} />
```

#### Quotes

```typescript
// ✅ Good
const name = 'John';

// ❌ Bad
const name = 'John';
```

## 🧪 Test Files

**Applies to:**

- `**/*.spec.ts`
- `**/*.spec.tsx`
- `**/*.test.ts`
- `**/*.test.tsx`

### Relaxed Rules

Test files have relaxed rules:

- `any` types are allowed
- No explicit return types needed
- Non-null assertions are allowed

```typescript
// ✅ Good - test code
describe('UserService', () => {
  it('should create user', () => {
    const mockData: any = { name: 'John' };
    expect(service.create(mockData)).toBeDefined();
  });
});
```

## 🔄 Auto-Fix

Many rules can be auto-fixed:

```bash
# Fix API code
pnpm lint:fix

# Fix specific file
npx eslint apps/api-hub/src/app/app.service.ts --fix

# Fix desktop app
npx eslint apps/desktop/src --fix
```

## 📦 Required Plugins

The following ESLint plugins are installed:

- `eslint-plugin-simple-import-sort` - Auto-sort imports/exports
- `eslint-plugin-import` - Import order validation
- `@eslint-react/eslint-plugin` - React-specific rules
- `@stylistic/eslint-plugin` - Code style rules

## 🎯 Migration Guide

### For API Code

If you're migrating existing API code:

1. **Remove explicit return types** (they're optional now)
2. **Run auto-fix** for import sorting: `pnpm lint:fix`
3. **Review `any` usage** (it's allowed but use wisely)

### For Desktop App

If you're migrating existing desktop code:

1. **Change to single quotes**: `pnpm lint:fix`
2. **Separate type imports**: `pnpm lint:fix`
3. **Fix import order**: `pnpm lint:fix`
4. **Remove unnecessary JSX braces**: `pnpm lint:fix`

## 💡 Tips

### API Development

1. **Let auto-sort handle imports** - Just write imports, let ESLint sort them
2. **Use `any` sparingly** - Even though it's allowed, prefer proper types
3. **Always handle promises** - Use `await` or `.catch()`

### Desktop Development

1. **Use type imports** - Separate types from values
2. **Follow import order** - Auto-fix will handle it
3. **Use single quotes** - Consistent with React community
4. **Avoid leaked conditionals** - Use proper conditional rendering

## 🐛 Common Issues

### Import sorting conflicts with Prettier

The import sorting is handled by ESLint, not Prettier. Make sure to run `pnpm lint:fix` after formatting.

### Type imports not working

Make sure you're using TypeScript 4.5+ and have `"moduleResolution": "node"` in your tsconfig.

### React rules not applying

Check that your file is in the `apps/desktop` directory and has `.tsx` extension.

## 📚 Resources

- [simple-import-sort](https://github.com/lydell/eslint-plugin-simple-import-sort)
- [eslint-plugin-import](https://github.com/import-js/eslint-plugin-import)
- [@eslint-react](https://github.com/Rel1cx/eslint-react)
- [@stylistic/eslint-plugin](https://eslint.style/)
