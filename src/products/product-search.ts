import { Prisma } from '@prisma/client';

/**
 * Product search and the Shopping feed's pure parts (docs/features/shop.md,
 * phase 3). Search matches products.searchText with pg_trgm, so parts of words
 * ("shoe" finds "shoes") and small spelling mistakes ("addidas") still match.
 */

// Feed and search pages.
export const FEED_PAGE_SIZE = 20;
// Search pages by offset; past this it's time to narrow the search.
export const SEARCH_MAX_OFFSET = 1000;
// Words searched; more are ignored.
export const SEARCH_MAX_WORDS = 6;
export const SEARCH_QUERY_MAX = 80;
// How alike a word and a word in the text must be (0..1) to count as a match
// when it isn't contained exactly. 0.45 lets "addidas" find "adidas" but not
// "and" find "hand".
export const WORD_SIMILARITY_THRESHOLD = 0.45;
// Shown in the Shopping tab's "Live shopping now" row.
export const LIVE_ROW_MAX = 20;
export const SHOPS_SEARCH_MAX = 20;
// The feed shows no more than this many of one seller in a row.
export const FEED_MAX_RUN = 2;

export type SearchSort = 'relevance' | 'newest' | 'price_asc' | 'price_desc';
export const SEARCH_SORTS: readonly SearchSort[] = [
  'relevance',
  'newest',
  'price_asc',
  'price_desc',
];

/** Which products' searchText to rebuild: one product, or all of a seller's. */
export type SearchTextScope = { productId: string } | { sellerId: string };

type RawExecutor = Pick<Prisma.TransactionClient, '$executeRaw'>;

/**
 * Rebuilds searchText from the product (with its category's key, so
 * "shoes" or "electronics" finds the category) and its seller. The one place the text
 * is built (the migration that added it builds the same). Run after a product
 * is saved, and when a shop or its owner is renamed.
 */
export function refreshSearchText(db: RawExecutor, scope: SearchTextScope): Promise<number> {
  const where =
    'productId' in scope
      ? Prisma.sql`p."id" = ${scope.productId}::uuid`
      : Prisma.sql`p."sellerId" = ${scope.sellerId}`;
  return db.$executeRaw`
    UPDATE "products" p
    SET "searchText" = lower(regexp_replace(concat_ws(' ',
          p."title", p."caption", array_to_string(p."tags", ' '), p."description", lower(p."category"::text),
          s."shopName", s."city", u."username", u."displayName"
        ), '\\s+', ' ', 'g'))
    FROM "seller_profiles" s
    JOIN "users" u ON u."id" = s."userId"
    WHERE s."userId" = p."sellerId" AND ${where}`;
}

/** What someone typed, as the words to search: lowercase, at most six. */
export function searchWords(query: string | undefined): string[] {
  if (!query) return [];
  const words = query
    .toLowerCase()
    .normalize('NFC')
    .slice(0, SEARCH_QUERY_MAX)
    // Spaces and punctuation, Ethiopic too (፡ ። ፣ ፤ ፥ ፦ ፧ ፨).
    .split(/[\s,.;:!?()"'#@\u1361-\u1368]+/u)
    .filter((word) => word.length > 0);
  return [...new Set(words)].slice(0, SEARCH_MAX_WORDS);
}

// LIKE's wildcards (and its escape), taken literally.
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** A word anywhere: LIKE '%…%'. */
export function likeContains(word: string): string {
  return `%${escapeLike(word)}%`;
}

/** Text at the start: LIKE '…%'. */
export function likeStartsWith(text: string): string {
  return `${escapeLike(text)}%`;
}

/**
 * Whether a word is long enough to compare by trigrams. One or two letters
 * have too few trigrams to mean anything, so those must appear as they are.
 */
export function fuzzyWord(word: string): boolean {
  return [...word].length >= 3;
}

/** The search page cursor: an offset, opaque to the app. */
export function encodeOffset(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset })).toString('base64url');
}

/** The offset in a cursor; 0 for none or one that isn't ours. */
export function decodeOffset(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const { o } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { o?: unknown };
    return Number.isInteger(o) && (o as number) > 0 ? Math.min(o as number, SEARCH_MAX_OFFSET) : 0;
  } catch {
    return 0;
  }
}

/**
 * The feed cursor. The feed shows products of sellers live now first, then
 * everyone else's, each newest first; the cursor says which part it's in and
 * the last product id shown (ids are time-ordered UUIDv7).
 */
export interface FeedCursor {
  phase: 'live' | 'rest';
  before?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeFeedCursor(cursor: FeedCursor): string {
  return Buffer.from(JSON.stringify({ p: cursor.phase, b: cursor.before })).toString('base64url');
}

/** The feed position in a cursor; the start for none or one that isn't ours. */
export function decodeFeedCursor(cursor: string | undefined): FeedCursor {
  if (!cursor) return { phase: 'live' };
  try {
    const { p, b } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      p?: unknown;
      b?: unknown;
    };
    if (p !== 'live' && p !== 'rest') return { phase: 'live' };
    return typeof b === 'string' && UUID.test(b) ? { phase: p, before: b } : { phase: p };
  } catch {
    return { phase: 'live' };
  }
}

/**
 * Reorders a page so no seller has more than [maxRun] products in a row,
 * keeping the order otherwise. When only one seller's products are left they
 * go at the end - nothing is dropped.
 */
export function limitRuns<T>(
  items: readonly T[],
  sellerOf: (item: T) => string,
  maxRun = FEED_MAX_RUN,
): T[] {
  const waiting = [...items];
  const result: T[] = [];
  while (waiting.length > 0) {
    const tail = result.slice(-maxRun);
    const blocked =
      tail.length === maxRun && tail.every((item) => sellerOf(item) === sellerOf(tail[0]))
        ? sellerOf(tail[0])
        : null;
    const index = blocked === null ? 0 : waiting.findIndex((item) => sellerOf(item) !== blocked);
    result.push(...waiting.splice(index === -1 ? 0 : index, 1));
  }
  return result;
}
