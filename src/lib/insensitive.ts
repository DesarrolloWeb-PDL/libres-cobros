/**
 * Prisma compiles `equals` with `mode: 'insensitive'` to a raw ILIKE bind,
 * where `\`, `%` and `_` are LIKE wildcards — and `_` is legal (and common)
 * in emails, so an unescaped `a_b@x.test` would pattern-match `axb@x.test`.
 * Escape the wildcards so the comparison is case-insensitive but still EXACT.
 */
export function escapeInsensitivePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
