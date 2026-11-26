/**
 * Joins class names without tailwind-merge. `cn` from ui-shared runs tailwind-merge with its
 * default config, which treats the design-system font sizes (`text-callout`, `text-body`, …) as
 * text colours and drops them when a colour token (`text-label`, `text-secondary`, …) follows.
 * Use this for our own elements; use `cn` only to override a primitive's classes.
 */
export function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}
