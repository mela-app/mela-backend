import { ProductCategory, SellerPlan, SellerStatus } from '@prisma/client';

/**
 * The rules of selling on Mela (docs/features/shop.md), kept apart from the
 * database so the app, the console and the tests agree on them.
 */

/** The seller rules a person agrees to when applying; bump it when they change. */
export const SELLER_POLICY_VERSION = '2026-12-10';

/** The seller rules the app shows before applying (SELLER_POLICY_VERSION). */
export const SELLER_POLICY_RULES: readonly string[] = [
  'Sell only real products you have, and show them honestly: what buyers see in your photos and lives is what they get.',
  'Not allowed: weapons, drugs, alcohol and tobacco, medicines, fake or stolen goods, animals, adult content, and anything else illegal in Ethiopia.',
  'Buyers who tap Call see your business phone. Answer them respectfully and keep to what you agree with them.',
  "Deals are between you and the buyer: Mela doesn't take payments yet and isn't responsible for delivery.",
  'Breaking these rules can pause or end your selling. Products people report may be hidden.',
];

/** How many products each plan may keep (not counting deleted ones). */
export const PLAN_PRODUCT_LIMITS: Record<SellerPlan, number> = {
  FREE: 5,
};

/** The most staff may give one seller. */
export const MAX_CUSTOM_PRODUCT_LIMIT = 1000;

/** A rejected person may apply again after this many days. */
export const REAPPLY_AFTER_REJECTION_DAYS = 7;
/** Someone whose selling was revoked may apply again after this many days. */
export const REAPPLY_AFTER_REVOKE_DAYS = 30;

export const SHOP_NAME_MIN = 2;
export const SHOP_NAME_MAX = 60;
export const CITY_MAX = 60;
export const ABOUT_MAX = 500;
export const DECISION_REASON_MIN = 5;
export const DECISION_REASON_MAX = 500;

/** What the app and the console call each category, in the order they're offered. */
export const PRODUCT_CATEGORY_LABELS: Record<ProductCategory, string> = {
  CLOTHING: 'Clothing',
  SHOES: 'Shoes',
  BEAUTY: 'Beauty',
  ELECTRONICS: 'Phones & electronics',
  HOME: 'Home',
  KIDS: 'Kids',
  FOOD: 'Food',
  OTHER: 'Other',
};

export function productCategories(): { key: ProductCategory; label: string }[] {
  return (Object.keys(PRODUCT_CATEGORY_LABELS) as ProductCategory[]).map((key) => ({
    key,
    label: PRODUCT_CATEGORY_LABELS[key],
  }));
}

/** Whether [status] sells right now: the badge, the shop and (later) showing products. */
export function isSelling(status: SellerStatus | null | undefined): boolean {
  return status === SellerStatus.APPROVED;
}

/** How many products the seller may keep: staff's own limit, else the plan's. */
export function productLimitOf(seller: { plan: SellerPlan; productLimit: number | null }): number {
  return seller.productLimit ?? PLAN_PRODUCT_LIMITS[seller.plan];
}

/**
 * How many photos the seller may keep across all their products (product
 * owner, 2026-12-16): the same number as their product limit - on the free
 * plan 5 in all, so one product with 5 photos or five with 1 each. Staff's
 * own limit raises both. Every product needs a photo, so this also keeps
 * them within their product limit.
 */
export function photoLimitOf(seller: { plan: SellerPlan; productLimit: number | null }): number {
  return productLimitOf(seller);
}

/**
 * When the person may send a new application: now (null) when they never
 * applied or closed their shop themselves; a date after a rejection or a
 * revoke; never (undefined) while one is waiting or they already sell.
 */
export function applyOpensAt(
  seller: { status: SellerStatus; decidedAt: Date | null } | null,
): Date | null | undefined {
  if (!seller) return null;
  // Stopped at their own request: no penalty.
  if (seller.status === SellerStatus.CLOSED) return null;
  const days =
    seller.status === SellerStatus.REJECTED
      ? REAPPLY_AFTER_REJECTION_DAYS
      : seller.status === SellerStatus.REVOKED
        ? REAPPLY_AFTER_REVOKE_DAYS
        : undefined;
  if (days === undefined) return undefined;
  if (!seller.decidedAt) return null;
  return new Date(seller.decidedAt.getTime() + days * 24 * 60 * 60 * 1000);
}

/** Whether the person may apply at [now]. */
export function canApply(
  seller: { status: SellerStatus; decidedAt: Date | null } | null,
  now: Date,
): boolean {
  const opensAt = applyOpensAt(seller);
  return opensAt === null || (opensAt !== undefined && opensAt.getTime() <= now.getTime());
}

/**
 * The business phone in international form, or null when it isn't one.
 * Ethiopian numbers may be written the local way: mobiles 0911 22 33 44,
 * 07..., and shops' landlines 011 551 2345 (area codes 011-058), also from
 * 251...; any other country's must start with + and its code.
 */
export function normalizePhone(input: string): string | null {
  const compact = input.trim().replace(/[\s\-().]/g, '');
  if (/^0[1-579]\d{8}$/.test(compact)) return `+251${compact.slice(1)}`;
  if (/^251[1-579]\d{8}$/.test(compact)) return `+${compact}`;
  if (/^\+251[1-579]\d{8}$/.test(compact)) return compact;
  // Another country: + then 8 to 15 digits, not starting with 0 (E.164).
  if (/^\+(?!251)[1-9]\d{7,14}$/.test(compact)) return compact;
  return null;
}

/** Which statuses each staff action starts from, and where it leads. */
export const SELLER_TRANSITIONS = {
  approve: { from: [SellerStatus.PENDING], to: SellerStatus.APPROVED },
  reject: { from: [SellerStatus.PENDING], to: SellerStatus.REJECTED },
  pause: { from: [SellerStatus.APPROVED], to: SellerStatus.PAUSED },
  resume: { from: [SellerStatus.PAUSED], to: SellerStatus.APPROVED },
  revoke: { from: [SellerStatus.APPROVED, SellerStatus.PAUSED], to: SellerStatus.REVOKED },
  // Only when the seller asked to stop selling (closeRequestedAt) - SellersService.decide.
  close: { from: [SellerStatus.APPROVED, SellerStatus.PAUSED], to: SellerStatus.CLOSED },
} as const satisfies Record<string, { from: readonly SellerStatus[]; to: SellerStatus }>;

export type SellerDecision = keyof typeof SELLER_TRANSITIONS;

/** Whether staff must say why: everything but approving and resuming. */
export function decisionNeedsReason(decision: SellerDecision): boolean {
  return decision === 'reject' || decision === 'pause' || decision === 'revoke';
}
