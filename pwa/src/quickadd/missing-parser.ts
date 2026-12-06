// Stands in for the compiled Kotlin parser when it has not been built (see pwa/quickadd-alias.ts).
export function parseQuickAdd(): string {
  throw new Error('The Kotlin quick-add parser is not built. Run `npm run build:quickadd` (needs a JDK).');
}
