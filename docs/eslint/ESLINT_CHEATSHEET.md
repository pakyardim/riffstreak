# ESLint TypeScript Cheat Sheet

Quick reference for fixing common ESLint errors in TypeScript projects.

## 🚀 Quick Commands

```bash
# Check all files
pnpm lint

# Auto-fix all files
pnpm lint:fix

# Check only changed files
pnpm lint:affected

# Check with zero warnings (CI mode)
pnpm lint:check

# Interactive check script
./scripts/eslint-check.sh
```

## 🔧 Common Fixes

### 1. Missing Return Type

**Error:** `Missing return type on function (@typescript-eslint/explicit-function-return-type)`

```typescript
// ❌ Bad
async function getUser() {
  return await fetchUser();
}

// ✅ Good
async function getUser(): Promise<User> {
  return await fetchUser();
}

// ✅ Also good (for void functions)
async function saveUser(user: User): Promise<void> {
  await db.save(user);
}
```

### 2. Unused Variables

**Error:** `'variable' is defined but never used (@typescript-eslint/no-unused-vars)`

```typescript
// ❌ Bad
function handler(req: Request, res: Response) {
  res.send('OK');
}

// ✅ Good - prefix with underscore
function handler(_req: Request, res: Response) {
  res.send('OK');
}

// ✅ Also good - remove if truly unused
function handler(res: Response) {
  res.send('OK');
}
```

### 3. Floating Promises

**Error:** `Promises must be awaited (@typescript-eslint/no-floating-promises)`

```typescript
// ❌ Bad
function processData() {
  saveToDatabase(); // Async function not awaited
}

// ✅ Good - await it
async function processData(): Promise<void> {
  await saveToDatabase();
}

// ✅ Also good - if intentionally not awaited
function processData() {
  void saveToDatabase(); // Explicitly ignore
}
```

### 4. Using `any` Type

**Error:** `Unexpected any. Specify a different type (@typescript-eslint/no-explicit-any)`

```typescript
// ❌ Bad
function process(data: any) {
  return data.value;
}

// ✅ Good - use unknown and type guard
function process(data: unknown) {
  if (typeof data === 'object' && data !== null && 'value' in data) {
    return data.value;
  }
  throw new Error('Invalid data');
}

// ✅ Also good - use proper type
interface Data {
  value: string;
}

function process(data: Data) {
  return data.value;
}
```

### 5. Prefer `const` Over `let`

**Error:** `'variable' is never reassigned. Use 'const' instead (prefer-const)`

```typescript
// ❌ Bad
let name = 'John';
console.log(name);

// ✅ Good
const name = 'John';
console.log(name);
```

### 6. No `var` Declarations

**Error:** `Unexpected var, use let or const instead (no-var)`

```typescript
// ❌ Bad
var count = 0;

// ✅ Good
let count = 0;
// or
const count = 0;
```

### 7. Type Imports

**Error:** `Use type-only imports (@typescript-eslint/consistent-type-imports)`

```typescript
// ❌ Bad
import { User, Product } from './types';

// ✅ Good
import { type User, type Product } from './types';

// ✅ Also good - if you need both types and values
import { type User, createUser } from './types';
```

### 8. Console Statements

**Error:** `Unexpected console statement (no-console)`

```typescript
// ❌ Bad
console.log('Debug info');

// ✅ Good - use console.warn or console.error (allowed)
console.warn('Warning message');
console.error('Error message');

// ✅ Also good - use proper logger
import { logger } from './logger';
logger.info('Debug info');
```

### 9. Equality Operators

**Error:** `Expected '===' and instead saw '==' (eqeqeq)`

```typescript
// ❌ Bad
if (value == null) {
  // ...
}

// ✅ Good
if (value === null || value === undefined) {
  // ...
}

// ✅ Also good - use nullish check
if (value == null) {
  // This is actually allowed for null checks
  // ...
}
```

### 10. Missing Curly Braces

**Error:** `Expected { after 'if' condition (curly)`

```typescript
// ❌ Bad
if (condition) doSomething();

// ✅ Good
if (condition) {
  doSomething();
}
```

### 11. Non-Null Assertion

**Error:** `Forbidden non-null assertion (@typescript-eslint/no-non-null-assertion)`

```typescript
// ❌ Bad
const value = maybeValue!;

// ✅ Good - use type guard
if (maybeValue !== null && maybeValue !== undefined) {
  const value = maybeValue;
}

// ✅ Also good - use optional chaining
const value = maybeValue ?? defaultValue;
```

### 12. Prefer Optional Chain

**Error:** `Prefer using optional chain (@typescript-eslint/prefer-optional-chain)`

```typescript
// ❌ Bad
const name = user && user.profile && user.profile.name;

// ✅ Good
const name = user?.profile?.name;
```

### 14. Interface Naming

**Error:** `Interface name must not have an I prefix (@typescript-eslint/naming-convention)`

```typescript
// ❌ Bad
interface IUser {
  name: string;
}

// ✅ Good
interface User {
  name: string;
}
```

### 15. Awaiting Non-Promises

**Error:** `Unexpected await of a non-Promise value (@typescript-eslint/await-thenable)`

```typescript
// ❌ Bad
const value = await 42;

// ✅ Good
const value = 42;

// ✅ Or if it's actually a promise
const value = await Promise.resolve(42);
```

## 🎯 File-Specific Rules

### React Components (.tsx)

```typescript
// No need for explicit return types
export function MyComponent() {
  return <div>Hello</div>;
}

// No need to import React
// import React from 'react'; ❌
```

### NestJS Services/Controllers

```typescript
// Must have explicit return types
@Injectable()
export class UserService {
  // ✅ Good
  async getUser(id: string): Promise<User> {
    return await this.db.user.findUnique({ where: { id } });
  }

  // ❌ Bad - missing return type
  async getUser(id: string) {
    return await this.db.user.findUnique({ where: { id } });
  }
}
```

### Test Files (.spec.ts, .test.ts)

```typescript
// Relaxed rules - any is allowed
describe('MyService', () => {
  it('should work', () => {
    const mockData: any = { foo: 'bar' }; // ✅ OK in tests
    expect(service.process(mockData)).toBe(true);
  });
});
```

## 🔍 Debugging ESLint Issues

### Check ESLint Version

```bash
npx eslint --version
```

### Validate Config

```bash
npx eslint --print-config src/index.ts
```

### Debug Specific File

```bash
npx eslint src/file.ts --debug
```

### Check What Files Are Linted

```bash
npx eslint . --debug 2>&1 | grep "Processing"
```

## 🛠️ VS Code Integration

Make sure you have these extensions installed:

- `dbaeumer.vscode-eslint` - ESLint extension
- `esbenp.prettier-vscode` - Prettier extension

Settings are already configured in `.vscode/settings.json` to auto-fix on save!

## 📚 Additional Resources

- [TypeScript ESLint Rules](https://typescript-eslint.io/rules/)
- [ESLint Core Rules](https://eslint.org/docs/latest/rules/)
- [Nx ESLint Plugin](https://nx.dev/nx-api/eslint)

## 💡 Pro Tips

1. **Run lint before commit**: Add to your git hooks
2. **Use `lint:affected`**: Only lint changed files for speed
3. **Fix incrementally**: Don't try to fix everything at once
4. **Disable rules carefully**: Only disable if you have a good reason
5. **Use inline comments**: For one-off exceptions
   ```typescript
   // eslint-disable-next-line @typescript-eslint/no-explicit-any
   const data: any = legacyFunction();
   ```

## 🚨 Emergency: Disable a Rule

### For a single line

```typescript
// eslint-disable-next-line rule-name
const problematicCode = something();
```

### For a block

```typescript
/* eslint-disable rule-name */
const problematicCode1 = something();
const problematicCode2 = somethingElse();
/* eslint-enable rule-name */
```

### For entire file

```typescript
/* eslint-disable rule-name */
// Rest of file...
```

### In config (not recommended)

```javascript
// eslint.config.mjs
{
  files: ['**/*.ts'],
  rules: {
    'rule-name': 'off',
  },
}
```
