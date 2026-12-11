import { SellerPlan, SellerStatus } from '@prisma/client';
import {
  applyOpensAt,
  canApply,
  decisionNeedsReason,
  isSelling,
  normalizePhone,
  productCategories,
  productLimitOf,
  SELLER_TRANSITIONS,
} from './seller-rules';

const DAY = 24 * 60 * 60 * 1000;

describe('seller rules', () => {
  const decided = new Date('2026-12-01T10:00:00Z');

  describe('normalizePhone', () => {
    it.each([
      ['0911223344', '+251911223344'],
      ['0911 22 33 44', '+251911223344'],
      ['0711-22-33-44', '+251711223344'],
      ['251911223344', '+251911223344'],
      ['+251 911 223 344', '+251911223344'],
      ['(+251) 911-223-344', '+251911223344'],
      ['+14155552671', '+14155552671'],
      // Shops' landlines: Addis Ababa (011), Adama (022), Hawassa (046).
      ['011 551 2345', '+251115512345'],
      ['0221 12 34 56', '+251221123456'],
      ['+251 46 220 1234', '+251462201234'],
    ])('puts %s in international form', (input, expected) => {
      expect(normalizePhone(input)).toBe(expected);
    });

    it.each([
      '',
      '12345',
      '0811223344', // no such prefix
      '0611223344', // no such area code
      '091122334', // too short
      '09112233445', // too long
      '+2510911223344', // a 0 after the country code
      '+251811223344',
      '+0123456789',
      'call me',
    ])('refuses %p', (input) => {
      expect(normalizePhone(input)).toBeNull();
    });
  });

  describe('applying again', () => {
    it('lets someone who never applied apply now', () => {
      expect(applyOpensAt(null)).toBeNull();
      expect(canApply(null, decided)).toBe(true);
    });

    it('waits a week after a rejection', () => {
      const rejected = { status: SellerStatus.REJECTED, decidedAt: decided };
      expect(applyOpensAt(rejected)).toEqual(new Date(decided.getTime() + 7 * DAY));
      expect(canApply(rejected, new Date(decided.getTime() + 7 * DAY - 1))).toBe(false);
      expect(canApply(rejected, new Date(decided.getTime() + 7 * DAY))).toBe(true);
    });

    it('waits 30 days after a revoke', () => {
      const revoked = { status: SellerStatus.REVOKED, decidedAt: decided };
      expect(canApply(revoked, new Date(decided.getTime() + 29 * DAY))).toBe(false);
      expect(canApply(revoked, new Date(decided.getTime() + 30 * DAY))).toBe(true);
    });

    it.each([SellerStatus.PENDING, SellerStatus.APPROVED, SellerStatus.PAUSED])(
      'never while %s',
      (status) => {
        const seller = { status, decidedAt: decided };
        expect(applyOpensAt(seller)).toBeUndefined();
        expect(canApply(seller, new Date(decided.getTime() + 365 * DAY))).toBe(false);
      },
    );
  });

  it('sells only while approved', () => {
    expect(isSelling(SellerStatus.APPROVED)).toBe(true);
    for (const status of [
      SellerStatus.PENDING,
      SellerStatus.REJECTED,
      SellerStatus.PAUSED,
      SellerStatus.REVOKED,
      null,
      undefined,
    ]) {
      expect(isSelling(status)).toBe(false);
    }
  });

  it("takes staff's own product limit over the plan's", () => {
    expect(productLimitOf({ plan: SellerPlan.FREE, productLimit: null })).toBe(5);
    expect(productLimitOf({ plan: SellerPlan.FREE, productLimit: 25 })).toBe(25);
  });

  it('needs a reason to reject, pause or revoke, not to approve or resume', () => {
    expect(decisionNeedsReason('reject')).toBe(true);
    expect(decisionNeedsReason('pause')).toBe(true);
    expect(decisionNeedsReason('revoke')).toBe(true);
    expect(decisionNeedsReason('approve')).toBe(false);
    expect(decisionNeedsReason('resume')).toBe(false);
  });

  it('moves between statuses only the planned way', () => {
    expect(SELLER_TRANSITIONS.approve).toEqual({ from: ['PENDING'], to: 'APPROVED' });
    expect(SELLER_TRANSITIONS.pause.from).toEqual(['APPROVED']);
    expect(SELLER_TRANSITIONS.resume.from).toEqual(['PAUSED']);
    expect(SELLER_TRANSITIONS.revoke.from).toEqual(['APPROVED', 'PAUSED']);
  });

  it('offers the agreed categories, Other last', () => {
    const categories = productCategories();
    expect(categories.map((category) => category.label)).toEqual([
      'Clothing',
      'Shoes',
      'Beauty',
      'Phones & electronics',
      'Home',
      'Kids',
      'Food',
      'Other',
    ]);
  });
});
