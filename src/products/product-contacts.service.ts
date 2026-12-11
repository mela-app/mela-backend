import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ContactChannel } from '@prisma/client';
import { DomainEvents, ProductContactedPayload } from '../common/events/domain-events';
import { PrismaService } from '../common/prisma/prisma.service';
import { SocialService } from '../social/social.service';
import { BUYER_VISIBLE } from './product-rules';
import { PERSON } from './product-views';

/** A repeat tap by the same person, product and channel within this long isn't recorded again. */
export const CONTACT_REPEAT_WINDOW_MS = 10 * 60 * 1000;
/** Who contacted about a product loads this many at a time. */
export const CONTACTS_PAGE_SIZE = 30;

const PRODUCT_NOT_FOUND = {
  message: 'This product is no longer available',
  code: 'PRODUCT_NOT_FOUND',
} as const;

/**
 * Contacting a seller about a product (docs/features/shop.md, phase 5). A tap
 * on **Call** reveals the seller's business phone - only to someone signed
 * in, only then - and a tap on **Call** or **Message** is recorded: the
 * seller's "people who contacted you", and the seed of orders later.
 */
@Injectable()
export class ProductContactsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly social: SocialService,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * Records [buyerId]'s tap on [productId] - once per person, product and
   * channel in a short while - and, for a call, gives the phone to dial.
   */
  async contact(
    productId: string,
    buyerId: string,
    channel: ContactChannel,
    streamId?: string,
  ): Promise<{ phone: string | null }> {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, ...BUYER_VISIBLE },
      select: { id: true, title: true, sellerId: true, seller: { select: { phone: true } } },
    });
    if (!product) throw new NotFoundException(PRODUCT_NOT_FOUND);
    if (product.sellerId === buyerId) {
      throw new BadRequestException({
        message: "It's your own product",
        code: 'OWN_PRODUCT',
      });
    }
    // Someone blocked either way can't see the product at all.
    if (await this.social.isBlockedEitherWay(buyerId, product.sellerId)) {
      throw new NotFoundException(PRODUCT_NOT_FOUND);
    }

    const recent = await this.prisma.productContact.findFirst({
      where: {
        buyerId,
        productId,
        channel,
        createdAt: { gte: new Date(Date.now() - CONTACT_REPEAT_WINDOW_MS) },
      },
      select: { id: true },
    });
    if (!recent) {
      // Only a live of this seller counts as where it happened.
      const live = streamId
        ? await this.prisma.stream.findFirst({
            where: { id: streamId, hostId: product.sellerId },
            select: { id: true },
          })
        : null;
      await this.prisma.productContact.create({
        data: { productId, buyerId, sellerId: product.sellerId, channel, streamId: live?.id },
      });
      this.events.emit(DomainEvents.ProductContacted, {
        productId,
        sellerId: product.sellerId,
        buyerId,
        channel,
        streamId: live?.id ?? null,
        title: product.title,
      } satisfies ProductContactedPayload);
    }
    return { phone: channel === ContactChannel.CALL ? product.seller.phone : null };
  }

  /**
   * For the seller: who contacted them about [productId], newest first - how,
   * and in which live. Nobody blocked either way.
   */
  async contactsOf(productId: string, sellerId: string, cursor?: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, sellerId },
      select: { id: true },
    });
    if (!product) throw new NotFoundException(PRODUCT_NOT_FOUND);
    const blocked = await this.social.blockedEitherWayUserIds(sellerId);
    const rows = await this.prisma.productContact.findMany({
      where: {
        productId,
        ...(blocked.length > 0 && { buyerId: { notIn: blocked } }),
        ...(cursor && { id: { lt: cursor } }),
      },
      orderBy: { id: 'desc' },
      take: CONTACTS_PAGE_SIZE + 1,
      select: {
        id: true,
        channel: true,
        createdAt: true,
        streamId: true,
        buyer: { select: PERSON },
        stream: { select: { title: true } },
      },
    });
    const page = rows.slice(0, CONTACTS_PAGE_SIZE);
    return {
      items: page.map((row) => ({
        id: row.id,
        user: row.buyer,
        channel: row.channel,
        streamId: row.streamId,
        streamTitle: row.stream?.title ?? null,
        createdAt: row.createdAt,
      })),
      nextCursor: rows.length > CONTACTS_PAGE_SIZE ? page[page.length - 1].id : null,
    };
  }
}
