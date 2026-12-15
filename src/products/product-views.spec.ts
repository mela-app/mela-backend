import { ProductCondition, ProductStatus } from '@prisma/client';
import { cardView, CARD_SELECT } from './product-views';
import { PRODUCT_PHOTOS_MAX } from './product-rules';

describe('cardView', () => {
  const row = {
    id: 'p1',
    title: 'Bag',
    caption: null,
    priceMinor: 150_000,
    currency: 'ETB',
    category: 'OTHER',
    condition: ProductCondition.NEW,
    stock: 1,
    status: ProductStatus.ACTIVE,
    createdAt: new Date('2026-12-14T00:00:00Z'),
    photos: [{ url: 'https://cdn/1.jpg' }, { url: 'https://cdn/2.jpg' }],
    _count: { photos: 2 },
  };

  it('carries every photo, the cover first, to swipe through on the card', () => {
    expect(cardView(row as never)).toMatchObject({
      coverUrl: 'https://cdn/1.jpg',
      photoUrls: ['https://cdn/1.jpg', 'https://cdn/2.jpg'],
      photoCount: 2,
    });
  });

  it('a product without photos has an empty list', () => {
    expect(cardView({ ...row, photos: [], _count: { photos: 0 } } as never)).toMatchObject({
      coverUrl: null,
      photoUrls: [],
    });
  });

  it('selects up to the most photos a product may have', () => {
    expect(CARD_SELECT.photos.take).toBe(PRODUCT_PHOTOS_MAX);
  });
});
