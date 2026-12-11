import { randomUUID } from 'crypto';
import { Prisma, ProductStatus, SellerStatus, UserStatus } from '@prisma/client';
import { CHAT_IMAGE_TYPES, ChatImageType } from '../chat/chat-images';

/**
 * The rules of a shop's products (docs/features/shop.md), kept apart from the
 * database so the app, the console and the tests agree on them.
 */

export const PRODUCT_TITLE_MIN = 2;
export const PRODUCT_TITLE_MAX = 80;
export const PRODUCT_CAPTION_MAX = 100;
export const PRODUCT_DESCRIPTION_MAX = 2000;
export const PRODUCT_PHOTOS_MIN = 1;
export const PRODUCT_PHOTOS_MAX = 5;
export const PRODUCT_TAGS_MAX = 5;
export const PRODUCT_TAG_MAX = 24;
export const PRODUCT_STOCK_MAX = 100_000;
/** Prices are in the currency's minor unit: 100 = 1 birr. */
export const PRODUCT_PRICE_MIN_MINOR = 100;
/** 10,000,000 birr - well inside a 32-bit column. */
export const PRODUCT_PRICE_MAX_MINOR = 1_000_000_000;
/** Every price is in birr for now; the column is there for other currencies later. */
export const PRODUCT_CURRENCY = 'ETB';
export const PRODUCT_REASON_MIN = 5;
export const PRODUCT_REASON_MAX = 500;
/** A shop's products load this many at a time. */
export const SHOP_PAGE_SIZE = 20;

/** The photo types a product may have (the same as chat photos); the extension follows the type. */
export const PRODUCT_PHOTO_TYPES = CHAT_IMAGE_TYPES;
export type ProductPhotoType = ChatImageType;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Where a new photo for [sellerId]'s products is stored - one fresh, unguessable key per upload. */
export function productPhotoKey(sellerId: string, contentType: ProductPhotoType): string {
  return `products/${sellerId}/${randomUUID()}.${PRODUCT_PHOTO_TYPES[contentType]}`;
}

/**
 * Only keys this API handed out to [sellerId] pass: a product can't point at
 * someone else's photo, a chat photo, or anywhere else in the bucket.
 */
export function isProductPhotoKey(key: string, sellerId: string): boolean {
  const prefix = `products/${sellerId}/`;
  return (
    key.startsWith(prefix) && new RegExp(`^${UUID}\\.(jpg|png)$`).test(key.slice(prefix.length))
  );
}

/** In the shop: what counts against the product limit, hidden ones included. */
export const IN_SHOP_STATUSES: readonly ProductStatus[] = [
  ProductStatus.ACTIVE,
  ProductStatus.SOLD_OUT,
];

/**
 * What buyers may see: in the shop, not hidden by staff, and its seller
 * selling (approved, account not suspended). One filter for every buyer-facing
 * query, so a paused seller's products disappear everywhere at once.
 */
export const BUYER_VISIBLE: Prisma.ProductWhereInput = {
  status: { in: [...IN_SHOP_STATUSES] },
  hiddenAt: null,
  seller: { status: SellerStatus.APPROVED, user: { status: UserStatus.ACTIVE } },
};

/** The same rule as BUYER_VISIBLE, for a product already loaded. */
export function isBuyerVisible(product: {
  status: ProductStatus;
  hiddenAt: Date | null;
  sellerStatus: SellerStatus;
  sellerUserStatus: UserStatus;
}): boolean {
  return (
    IN_SHOP_STATUSES.includes(product.status) &&
    product.hiddenAt === null &&
    product.sellerStatus === SellerStatus.APPROVED &&
    product.sellerUserStatus === UserStatus.ACTIVE
  );
}

/** Words on one line, single-spaced. */
export function cleanLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Paragraphs kept, at most one blank line between them, no trailing spaces. */
export function cleanParagraphs(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Tags as search will match them: lowercase, without #, single-spaced, each
 * once, at most PRODUCT_TAGS_MAX of PRODUCT_TAG_MAX characters.
 */
export function cleanTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const raw of tags) {
    const tag = cleanLine(raw.replace(/^#+/, '')).toLowerCase().slice(0, PRODUCT_TAG_MAX).trim();
    if (tag) seen.add(tag);
    if (seen.size === PRODUCT_TAGS_MAX) break;
  }
  return [...seen];
}

/** The price as people read it: "1,250 birr", or "1,250.50 birr" when there are santim. */
export function formatPrice(priceMinor: number, currency: string = PRODUCT_CURRENCY): string {
  const whole = Math.floor(priceMinor / 100);
  const cents = priceMinor % 100;
  const amount =
    whole.toLocaleString('en-US') + (cents === 0 ? '' : `.${String(cents).padStart(2, '0')}`);
  return currency === PRODUCT_CURRENCY ? `${amount} birr` : `${amount} ${currency}`;
}

/** What staff may do to a product. */
export type ProductModeration = 'hide' | 'unhide' | 'remove';
