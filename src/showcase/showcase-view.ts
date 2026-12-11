import { Prisma } from '@prisma/client';
import { LiveShowcaseView } from '../common/events/domain-events';

/** What the showcase needs of a product: enough to draw it, not the description. */
export const SHOWCASE_PRODUCT_SELECT = {
  id: true,
  title: true,
  caption: true,
  priceMinor: true,
  currency: true,
  stock: true,
  photos: { orderBy: { position: 'asc' }, select: { url: true } },
} satisfies Prisma.ProductSelect;

export type ShowcaseProductRow = Prisma.ProductGetPayload<{
  select: typeof SHOWCASE_PRODUCT_SELECT;
}>;

/** The showcase columns of a live. */
export interface ShowcaseColumns {
  showcaseProductId: string | null;
  showcasePhoto: number;
  showcaseMinimized: boolean;
  showcaseX: number;
  showcaseY: number;
}

export const SHOWCASE_COLUMNS = {
  showcaseProductId: true,
  showcasePhoto: true,
  showcaseMinimized: true,
  showcaseX: true,
  showcaseY: true,
} as const;

/** The showcase as phones draw it; the photo index is kept inside the product's photos. */
export function showcaseView(
  columns: ShowcaseColumns,
  product: ShowcaseProductRow,
): LiveShowcaseView {
  const photos = product.photos.map((photo) => photo.url);
  return {
    product: {
      id: product.id,
      title: product.title,
      caption: product.caption,
      priceMinor: product.priceMinor,
      currency: product.currency,
      stock: product.stock,
      photos,
    },
    photo: Math.min(Math.max(columns.showcasePhoto, 0), Math.max(photos.length - 1, 0)),
    minimized: columns.showcaseMinimized,
    x: columns.showcaseX,
    y: columns.showcaseY,
  };
}
