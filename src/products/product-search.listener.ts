import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  DomainEvents,
  SellerUpdatedPayload,
  UserProfileModeratedPayload,
  UserProfileUpdatedPayload,
} from '../common/events/domain-events';
import { PrismaService } from '../common/prisma/prisma.service';
import { refreshSearchText } from './product-search';

// What of a shop, and of its owner, products are found by.
const SHOP_FIELDS = ['shopName', 'city'];
const PERSON_FIELDS = ['username', 'displayName'];

/**
 * Keeps products findable by their shop and seller: when a shop's name or city
 * changes, or its owner's username or name (by themselves or by staff), their
 * products' searchText is rebuilt. Async, so a rename is never slowed or failed
 * by it; a miss heals on the product's next save.
 */
@Injectable()
export class ProductSearchListener {
  private readonly logger = new Logger(ProductSearchListener.name);

  constructor(private readonly prisma: PrismaService) {}

  @OnEvent(DomainEvents.SellerUpdated, { async: true })
  onSellerUpdated(payload: SellerUpdatedPayload) {
    if (payload.fields.some((field) => SHOP_FIELDS.includes(field))) {
      return this.refresh(payload.userId);
    }
  }

  @OnEvent(DomainEvents.UserProfileUpdated, { async: true })
  onProfileUpdated(payload: UserProfileUpdatedPayload) {
    if (payload.fields.some((field) => PERSON_FIELDS.includes(field))) {
      return this.refresh(payload.userId);
    }
  }

  @OnEvent(DomainEvents.UserProfileModerated, { async: true })
  onProfileModerated(payload: UserProfileModeratedPayload) {
    if (Object.keys(payload.changes).some((field) => PERSON_FIELDS.includes(field))) {
      return this.refresh(payload.userId);
    }
  }

  private async refresh(sellerId: string) {
    try {
      await refreshSearchText(this.prisma, { sellerId });
    } catch (error) {
      this.logger.warn(`Product search text not refreshed for ${sellerId}: ${error}`);
    }
  }
}
