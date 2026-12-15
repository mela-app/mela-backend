import { Prisma } from '@prisma/client';
import { PRODUCT_PHOTOS_MAX } from './product-rules';

/**
 * How products look to buyers in lists: a seller's shop, the Shopping feed and
 * search. One shape everywhere, so the app shows one kind of card.
 */

export const PERSON = { id: true, username: true, displayName: true, avatarUrl: true } as const;

// What a card in a shop or a list needs: not the description. Every photo
// (at most PRODUCT_PHOTOS_MAX), so a buyer can swipe through them on the
// card before opening the product (product owner, 2026-12-14).
export const CARD_SELECT = {
  id: true,
  title: true,
  caption: true,
  priceMinor: true,
  currency: true,
  category: true,
  condition: true,
  stock: true,
  status: true,
  createdAt: true,
  photos: { orderBy: { position: 'asc' }, take: PRODUCT_PHOTOS_MAX, select: { url: true } },
  _count: { select: { photos: true } },
} satisfies Prisma.ProductSelect;

export type CardRow = Prisma.ProductGetPayload<{ select: typeof CARD_SELECT }>;

// A card in the feed or search, which also says whose it is.
export const FEED_CARD_SELECT = {
  ...CARD_SELECT,
  sellerId: true,
  seller: { select: { shopName: true, city: true, user: { select: PERSON } } },
} satisfies Prisma.ProductSelect;

export type FeedCardRow = Prisma.ProductGetPayload<{ select: typeof FEED_CARD_SELECT }>;

export function cardView(row: CardRow) {
  return {
    id: row.id,
    title: row.title,
    caption: row.caption,
    priceMinor: row.priceMinor,
    currency: row.currency,
    category: row.category,
    condition: row.condition,
    stock: row.stock,
    status: row.status,
    coverUrl: row.photos[0]?.url ?? null,
    // The cover first. Apps before 2026-12-14 read coverUrl and photoCount only.
    photoUrls: row.photos.map((photo) => photo.url),
    photoCount: row._count.photos,
    createdAt: row.createdAt,
  };
}

export function sellerView(seller: {
  shopName: string;
  city: string;
  user: { id: string; username: string; displayName: string; avatarUrl: string | null };
}) {
  const { id, username, displayName, avatarUrl } = seller.user;
  return {
    userId: id,
    shopName: seller.shopName,
    city: seller.city,
    user: { id, username, displayName, avatarUrl },
  };
}

/** A feed or search card: the product, its seller, and the seller's live if they're live. */
export function feedCardView(row: FeedCardRow, liveHosts: ReadonlyMap<string, string>) {
  const { sellerId, seller, ...card } = row;
  return {
    ...cardView(card),
    seller: sellerView(seller),
    liveId: liveHosts.get(sellerId) ?? null,
  };
}
