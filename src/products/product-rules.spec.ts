import { ProductStatus, SellerStatus, UserStatus } from '@prisma/client';
import {
  cleanLine,
  cleanParagraphs,
  cleanTags,
  formatPrice,
  isBuyerVisible,
  isProductPhotoKey,
  PRODUCT_TAG_MAX,
  PRODUCT_TAGS_MAX,
  productPhotoKey,
} from './product-rules';

describe('product rules', () => {
  describe('photo keys', () => {
    it('hands out a fresh key under the seller, typed by its content', () => {
      const jpg = productPhotoKey('seller-1', 'image/jpeg');
      const png = productPhotoKey('seller-1', 'image/png');
      expect(jpg).toMatch(/^products\/seller-1\/[0-9a-f-]{36}\.jpg$/);
      expect(png).toMatch(/\.png$/);
      expect(productPhotoKey('seller-1', 'image/jpeg')).not.toBe(jpg);
    });

    it("accepts only the seller's own keys", () => {
      const key = productPhotoKey('seller-1', 'image/jpeg');
      expect(isProductPhotoKey(key, 'seller-1')).toBe(true);
      expect(isProductPhotoKey(key, 'seller-2')).toBe(false);
      expect(isProductPhotoKey(key.replace('products/', 'chat-images/'), 'seller-1')).toBe(false);
      expect(isProductPhotoKey('products/seller-1/../avatars/x.jpg', 'seller-1')).toBe(false);
      expect(isProductPhotoKey('products/seller-1/not-a-uuid.jpg', 'seller-1')).toBe(false);
      expect(isProductPhotoKey(key.replace('.jpg', '.gif'), 'seller-1')).toBe(false);
    });
  });

  describe('who sees a product', () => {
    const visible = {
      status: ProductStatus.ACTIVE,
      hiddenAt: null,
      sellerStatus: SellerStatus.APPROVED,
      sellerUserStatus: UserStatus.ACTIVE,
    };

    it('shows active and sold-out products of a selling seller', () => {
      expect(isBuyerVisible(visible)).toBe(true);
      expect(isBuyerVisible({ ...visible, status: ProductStatus.SOLD_OUT })).toBe(true);
    });

    it('hides deleted, removed and hidden products', () => {
      expect(isBuyerVisible({ ...visible, status: ProductStatus.DELETED })).toBe(false);
      expect(isBuyerVisible({ ...visible, status: ProductStatus.REMOVED })).toBe(false);
      expect(isBuyerVisible({ ...visible, hiddenAt: new Date() })).toBe(false);
    });

    it('hides everything of a paused, revoked or suspended seller', () => {
      expect(isBuyerVisible({ ...visible, sellerStatus: SellerStatus.PAUSED })).toBe(false);
      expect(isBuyerVisible({ ...visible, sellerStatus: SellerStatus.REVOKED })).toBe(false);
      expect(isBuyerVisible({ ...visible, sellerUserStatus: UserStatus.SUSPENDED })).toBe(false);
    });
  });

  describe('text', () => {
    it('keeps a line on one line', () => {
      expect(cleanLine('  Red \n leather   shoes ')).toBe('Red leather shoes');
    });

    it('keeps paragraphs, at most one blank line apart', () => {
      expect(cleanParagraphs('  First  line \r\n\r\n\r\n\r\nSecond\t\tline  \n')).toBe(
        'First line\n\nSecond line',
      );
    });

    it('cleans tags: lowercase, no #, each once, a few short ones', () => {
      expect(cleanTags(['#Shoes', 'shoes', '  Leather   Boots ', '', '##'])).toEqual([
        'shoes',
        'leather boots',
      ]);
      const many = Array.from({ length: 9 }, (_, index) => `tag${index}`);
      expect(cleanTags(many)).toHaveLength(PRODUCT_TAGS_MAX);
      expect(cleanTags(['x'.repeat(40)])[0]).toHaveLength(PRODUCT_TAG_MAX);
    });
  });

  it('writes prices the way people read them', () => {
    expect(formatPrice(125_000)).toBe('1,250 birr');
    expect(formatPrice(125_050)).toBe('1,250.50 birr');
    expect(formatPrice(100, 'USD')).toBe('1 USD');
  });
});
