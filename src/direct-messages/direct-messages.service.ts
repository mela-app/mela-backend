import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma, SellerStatus, UserStatus } from '@prisma/client';
import { BannedPhrasesService } from '../chat/banned-phrases.service';
import { ChatImageType } from '../chat/chat-images';
import { ChatTextError, cleanChatText } from '../chat/chat-text';
import { AllowedLinks, allowedLinksFrom, hasDisallowedLink } from '../chat/link-policy';
import {
  DirectMessageDeletedPayload,
  DirectMessageEditedPayload,
  DirectMessageErasedPayload,
  DirectMessagePerson,
  DirectMessagesHiddenPayload,
  DirectMessageSentPayload,
  DirectMessageSnapshot,
  DirectMessagesReadPayload,
  DomainEvents,
} from '../common/events/domain-events';
import { PrismaService } from '../common/prisma/prisma.service';
import { RateLimit, RateLimitService } from '../common/rate-limit/rate-limit.service';
import { STORAGE_PROVIDER, StorageProvider } from '../common/storage/storage-provider.interface';
import { Page, SocialService } from '../social/social.service';
import { notBlockedEitherWayWith } from '../social/block-filters';
import { BUYER_VISIBLE } from '../products/product-rules';
import { directMessageImageKey, isDirectMessageImageKey } from './direct-message-images';
import { ConversationHistoryQueryDto } from './dto/conversation-history-query.dto';

/** Longer than live chat's 200: a conversation, not a comment on a live. */
export const DIRECT_MESSAGE_MAX_LENGTH = 1000;
export const DIRECT_MESSAGE_MAX_LINES = 20;

/** How long after sending a message its sender may still change its text. */
export const DIRECT_MESSAGE_EDIT_WINDOW_MS = 15 * 60 * 1000;

/** Five at once, then one a second - per sender, across all their conversations. */
export const DIRECT_MESSAGE_RATE_LIMIT: RateLimit = { capacity: 5, refillMs: 1000 };

/**
 * Messages to someone who isn't a friend - a seller, or a seller's reply -
 * on top of the above: twenty at once, then one every thirty seconds, per
 * sender. Keeps a shop's inbox from being spammed.
 */
export const DIRECT_MESSAGE_SHOP_RATE_LIMIT: RateLimit = { capacity: 20, refillMs: 30_000 };

/** Selling now: approved, account active. Anyone may message such a seller (docs/features/shop.md). */
const SELLING: Prisma.SellerProfileWhereInput = {
  status: SellerStatus.APPROVED,
  user: { status: UserStatus.ACTIVE },
};

/** Why a message may be sent: friends, or a shop (to a seller, or a seller replying). */
type MessageAccess = 'friends' | 'shop';

const PERSON_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
} satisfies Prisma.UserSelect;

const MESSAGE_SELECT = {
  id: true,
  senderId: true,
  recipientId: true,
  text: true,
  imageUrl: true,
  streamId: true,
  stream: {
    select: {
      id: true,
      title: true,
      status: true,
      thumbnailUrl: true,
      host: { select: PERSON_SELECT },
    },
  },
  productId: true,
  product: {
    select: {
      id: true,
      title: true,
      priceMinor: true,
      currency: true,
      status: true,
      photos: { orderBy: { position: 'asc' }, take: 1, select: { url: true } },
    },
  },
  clientId: true,
  createdAt: true,
  readAt: true,
  editedAt: true,
} satisfies Prisma.DirectMessageSelect;

/** The messages [userId] still sees: not the ones they deleted for themselves. */
function visibleTo(userId: string): Prisma.DirectMessageWhereInput {
  return {
    OR: [
      { senderId: userId, hiddenBySender: false },
      { recipientId: userId, hiddenByRecipient: false },
    ],
  };
}

const TEXT_ERRORS: Record<ChatTextError, string> = {
  MESSAGE_EMPTY: 'Write something first',
  MESSAGE_TOO_LONG: `Messages can be at most ${DIRECT_MESSAGE_MAX_LENGTH} characters`,
};

/** One row of the inbox: the other person, and where things stand with them. */
export interface ConversationView {
  user: DirectMessagePerson;
  lastMessage: DirectMessageSnapshot | null;
  // Messages from them this user hasn't read.
  unreadCount: number;
  // May write now: friends, or a shop (see DirectMessagesService.access). Otherwise
  // the history stays readable, but nothing new can be sent.
  canMessage: boolean;
}

export interface ConversationHistory {
  user: DirectMessagePerson;
  canMessage: boolean;
  // Oldest first.
  messages: DirectMessageSnapshot[];
  hasEarlier: boolean;
}

/**
 * Direct messages between friends - two people who follow each other - and
 * with shops: anyone may message an approved seller, and the seller may reply
 * to whoever wrote (docs/features/shop.md). The inbox, a conversation's
 * history, sending, and read receipts; realtime delivery goes through domain
 * events. See docs/features/messages.md.
 */
@Injectable()
export class DirectMessagesService {
  private readonly linkDomains: AllowedLinks;

  constructor(
    private readonly prisma: PrismaService,
    private readonly social: SocialService,
    private readonly bannedPhrases: BannedPhrasesService,
    private readonly rateLimit: RateLimitService,
    private readonly events: EventEmitter2,
    config: ConfigService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
  ) {
    this.linkDomains = allowedLinksFrom((key) => config.get<string>(key));
  }

  /**
   * Live chat's pipeline (docs/features/chat.md) on a longer message: clean
   * the text, the phrase filter, the sender's pace, the link policy - but
   * first, only between friends. A resend with the same `clientId` gets the
   * stored message back instead of a second one. With [imageKey] (from
   * createImageUploadUrl) it's a photo, and the text its caption - maybe empty.
   */
  async send(
    senderId: string,
    recipientId: string,
    rawText: string,
    clientId?: string,
    imageKey?: string,
    productId?: string,
  ): Promise<DirectMessageSnapshot> {
    assertNotSelf(senderId, recipientId);
    const cleaned = cleanChatText(rawText, DIRECT_MESSAGE_MAX_LENGTH, DIRECT_MESSAGE_MAX_LINES);
    if ('error' in cleaned && !(imageKey && cleaned.error === 'MESSAGE_EMPTY')) {
      throw new BadRequestException({ message: TEXT_ERRORS[cleaned.error], code: cleaned.error });
    }
    if (imageKey && !isDirectMessageImageKey(imageKey, senderId)) {
      throw new BadRequestException({ message: "That photo can't be sent", code: 'IMAGE_INVALID' });
    }
    const imageUrl = imageKey ? this.storage.publicUrl(imageKey) : null;

    if (clientId) {
      const earlier = await this.findSent(senderId, clientId);
      if (earlier) return this.resent(earlier, recipientId);
    }

    const people = await this.prisma.user.findMany({
      where: { id: { in: [senderId, recipientId] } },
      select: PERSON_SELECT,
    });
    const sender = people.find((person) => person.id === senderId);
    const recipient = people.find((person) => person.id === recipientId);
    if (!sender || !recipient) throw new NotFoundException('User not found');
    const access = await this.access(senderId, recipientId);
    if (!access) throw notAllowed();
    if (productId) await this.assertProduct(productId, senderId, recipientId);

    const text = await this.checkedText(senderId, 'error' in cleaned ? '' : cleaned.text);
    if (access === 'shop') await this.takeShopToken(senderId);
    let message: DirectMessageSnapshot;
    try {
      message = await this.store(
        senderId,
        recipientId,
        text,
        imageUrl,
        clientId,
        undefined,
        productId,
      );
    } catch (error) {
      // The same clientId sent twice at once: the other request stored it.
      const earlier =
        clientId && isUniqueViolation(error) ? await this.findSent(senderId, clientId) : null;
      if (earlier) return this.resent(earlier, recipientId);
      throw error;
    }

    this.events.emit(DomainEvents.DirectMessageSent, {
      message,
      sender,
      recipient,
      recipientUnreadCount: await this.unreadTotal(recipientId),
    } satisfies DirectMessageSentPayload);
    return message;
  }

  /**
   * A live [senderId] shared with [recipientId] (ShareService, docs/features/
   * share.md), as a message in their conversation: a card to join it from,
   * even after the push is gone. ShareService has already checked who may be
   * sent it and how often - friends or not - so none of a typed message's
   * checks apply. No push of its own: the live invite notification is it.
   */
  async shareLive(
    senderId: string,
    recipientId: string,
    streamId: string,
  ): Promise<DirectMessageSnapshot> {
    assertNotSelf(senderId, recipientId);
    const people = await this.prisma.user.findMany({
      where: { id: { in: [senderId, recipientId] } },
      select: PERSON_SELECT,
    });
    const sender = people.find((person) => person.id === senderId);
    const recipient = people.find((person) => person.id === recipientId);
    if (!sender || !recipient) throw new NotFoundException('User not found');
    const message = await this.store(senderId, recipientId, '', null, undefined, streamId);
    this.events.emit(DomainEvents.DirectMessageSent, {
      message,
      sender,
      recipient,
      recipientUnreadCount: await this.unreadTotal(recipientId),
    } satisfies DirectMessageSentPayload);
    return message;
  }

  /**
   * A presigned upload for a photo [senderId] is about to send [recipientId];
   * the app then sends the returned `imageKey` with the message. Only between
   * friends, like the message itself.
   */
  async createImageUploadUrl(senderId: string, recipientId: string, contentType: ChatImageType) {
    assertNotSelf(senderId, recipientId);
    if (!(await this.access(senderId, recipientId))) throw notAllowed();
    const imageKey = directMessageImageKey(senderId, contentType);
    return { ...(await this.storage.createUploadUrl(imageKey, contentType)), imageKey };
  }

  /** The inbox: newest conversation first, without anyone blocked either way (plan §6.4). */
  async listConversations(
    userId: string,
    cursor?: string,
    limit = 30,
  ): Promise<Page<ConversationView>> {
    const rows = await this.prisma.conversation.findMany({
      where: {
        OR: [
          { userAId: userId, userB: notBlockedEitherWayWith(userId) },
          { userBId: userId, userA: notBlockedEitherWayWith(userId) },
        ],
      },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
      select: {
        id: true,
        userA: { select: PERSON_SELECT },
        userB: { select: PERSON_SELECT },
        // The newest one this user still sees - a conversation they cleared has none.
        messages: {
          where: visibleTo(userId),
          orderBy: { id: 'desc' },
          take: 1,
          select: MESSAGE_SELECT,
        },
      },
    });
    const hasMore = rows.length > limit;
    // Cleared ("Delete chat"): out of the inbox until a new message arrives.
    const page = rows.slice(0, limit).filter((row) => row.messages.length > 0);
    const partnerIds = page.map((row) => (row.userA.id === userId ? row.userB.id : row.userA.id));

    const [unread, following, followers] = await Promise.all([
      this.prisma.directMessage.groupBy({
        by: ['senderId'],
        where: {
          recipientId: userId,
          readAt: null,
          hiddenByRecipient: false,
          senderId: { in: partnerIds },
        },
        _count: { _all: true },
      }),
      this.prisma.follow.findMany({
        where: { followerId: userId, followeeId: { in: partnerIds } },
        select: { followeeId: true },
      }),
      this.prisma.follow.findMany({
        where: { followeeId: userId, followerId: { in: partnerIds } },
        select: { followerId: true },
      }),
    ]);
    const unreadBySender = new Map(unread.map((group) => [group.senderId, group._count._all]));
    const followingIds = new Set(following.map((row) => row.followeeId));
    const followerIds = new Set(followers.map((row) => row.followerId));
    const friendIds = partnerIds.filter((id) => followingIds.has(id) && followerIds.has(id));
    const writable = await this.shopAccessAmong(
      userId,
      partnerIds.filter((id) => !friendIds.includes(id)),
    );
    for (const id of friendIds) writable.add(id);

    return {
      items: page.map((row) => {
        const user = row.userA.id === userId ? row.userB : row.userA;
        return {
          user,
          lastMessage: row.messages[0] ?? null,
          unreadCount: unreadBySender.get(user.id) ?? 0,
          canMessage: writable.has(user.id),
        };
      }),
      hasMore,
      nextCursor: hasMore ? rows[limit - 1].id : null,
    };
  }

  /** The inbox badge: every unread message, except from anyone blocked either way. */
  async unreadCount(userId: string): Promise<{ count: number }> {
    return { count: await this.unreadTotal(userId) };
  }

  /**
   * Staff erasing a reported message (docs/features/moderation.md): both
   * people's apps drop it, and a conversation left empty goes too. False
   * when it was already gone.
   */
  async erase(messageId: string, actorId: string): Promise<boolean> {
    const message = await this.prisma.directMessage.findUnique({
      where: { id: messageId },
      select: { conversationId: true, senderId: true, recipientId: true },
    });
    if (!message) return false;
    await this.remove(messageId);
    this.events.emit(DomainEvents.DirectMessageErased, {
      messageId,
      senderId: message.senderId,
      recipientId: message.recipientId,
      actorId,
      recipientUnreadCount: await this.unreadTotal(message.recipientId),
    } satisfies DirectMessageErasedPayload);
    return true;
  }

  // Gone for good, its photo too; the conversation keeps its newest remaining time, or goes when it was the last.
  private async remove(messageId: string): Promise<void> {
    const message = await this.prisma.directMessage.findUniqueOrThrow({
      where: { id: messageId },
      select: { conversationId: true, imageUrl: true },
    });
    await this.prisma.$transaction(async (tx) => {
      await tx.directMessage.delete({ where: { id: messageId } });
      const newest = await tx.directMessage.findFirst({
        where: { conversationId: message.conversationId },
        orderBy: { id: 'desc' },
        select: { createdAt: true },
      });
      if (newest) {
        await tx.conversation.update({
          where: { id: message.conversationId },
          data: { lastMessageAt: newest.createdAt },
        });
      } else {
        await tx.conversation.delete({ where: { id: message.conversationId } });
      }
    });
    if (message.imageUrl) void this.storage.deleteUrls([message.imageUrl]);
  }

  /**
   * The sender changes a message's text, within 15 minutes of sending it -
   * through the same filters as sending. Both people see the new text,
   * marked edited.
   */
  async edit(
    userId: string,
    otherId: string,
    messageId: string,
    rawText: string,
    now: Date = new Date(),
  ): Promise<DirectMessageSnapshot> {
    const message = await this.ownMessage(userId, otherId, messageId);
    if (message.streamId) {
      throw new BadRequestException({
        message: "A shared live can't be edited",
        code: 'NOT_EDITABLE',
      });
    }
    if (now.getTime() - message.createdAt.getTime() > DIRECT_MESSAGE_EDIT_WINDOW_MS) {
      throw new BadRequestException({
        message: 'Messages can only be edited for 15 minutes after sending',
        code: 'EDIT_WINDOW_PASSED',
      });
    }
    const cleaned = cleanChatText(rawText, DIRECT_MESSAGE_MAX_LENGTH, DIRECT_MESSAGE_MAX_LINES);
    // A photo's caption may be emptied; a plain message can't be.
    if ('error' in cleaned && !(message.imageUrl && cleaned.error === 'MESSAGE_EMPTY')) {
      throw new BadRequestException({ message: TEXT_ERRORS[cleaned.error], code: cleaned.error });
    }
    const cleanText = 'error' in cleaned ? '' : cleaned.text;
    if (cleanText === message.text) return message;
    const text = await this.checkedText(userId, cleanText);
    const edited = await this.prisma.directMessage.update({
      where: { id: message.id },
      data: { text, editedAt: now },
      select: MESSAGE_SELECT,
    });
    this.events.emit(DomainEvents.DirectMessageEdited, {
      message: edited,
    } satisfies DirectMessageEditedPayload);
    return edited;
  }

  /** The sender takes a message back: gone for both people. */
  async deleteForEveryone(userId: string, otherId: string, messageId: string) {
    const message = await this.ownMessage(userId, otherId, messageId);
    await this.remove(message.id);
    this.events.emit(DomainEvents.DirectMessageDeleted, {
      messageId: message.id,
      senderId: message.senderId,
      recipientId: message.recipientId,
      recipientUnreadCount: await this.unreadTotal(message.recipientId),
    } satisfies DirectMessageDeletedPayload);
    return { ok: true as const };
  }

  /** Gone from this person's own view only - sent or received; the other person keeps it. */
  async deleteForMe(userId: string, otherId: string, messageId: string) {
    assertNotSelf(userId, otherId);
    const message = await this.prisma.directMessage.findFirst({
      where: { id: messageId, conversation: pairOf(userId, otherId), ...visibleTo(userId) },
      select: { id: true, senderId: true },
    });
    if (!message) throw new NotFoundException('Message not found');
    await this.prisma.directMessage.update({
      where: { id: message.id },
      // Hidden unread counts as read: it would otherwise stay in the badge for good.
      data:
        message.senderId === userId
          ? { hiddenBySender: true }
          : { hiddenByRecipient: true, readAt: new Date() },
    });
    return this.hidden(userId, otherId, message.id);
  }

  /** "Delete chat": every message with [otherId] gone from this person's view, and the conversation from their inbox. */
  async clearConversation(userId: string, otherId: string) {
    assertNotSelf(userId, otherId);
    const pair = pairOf(userId, otherId);
    await this.prisma.$transaction([
      this.prisma.directMessage.updateMany({
        where: { conversation: pair, senderId: userId },
        data: { hiddenBySender: true },
      }),
      this.prisma.directMessage.updateMany({
        where: { conversation: pair, recipientId: userId, readAt: null },
        data: { readAt: new Date() },
      }),
      this.prisma.directMessage.updateMany({
        where: { conversation: pair, recipientId: userId },
        data: { hiddenByRecipient: true },
      }),
    ]);
    return this.hidden(userId, otherId, null);
  }

  private async hidden(userId: string, partnerId: string, messageId: string | null) {
    const unreadCount = await this.unreadTotal(userId);
    this.events.emit(DomainEvents.DirectMessagesHidden, {
      userId,
      partnerId,
      messageId,
      unreadCount,
    } satisfies DirectMessagesHiddenPayload);
    return { ok: true as const, unreadCount };
  }

  // A message of [userId]'s to [otherId] that they haven't deleted for themselves.
  private async ownMessage(userId: string, otherId: string, messageId: string) {
    assertNotSelf(userId, otherId);
    const message = await this.prisma.directMessage.findFirst({
      where: { id: messageId, conversation: pairOf(userId, otherId), hiddenBySender: false },
      select: MESSAGE_SELECT,
    });
    if (!message) throw new NotFoundException('Message not found');
    if (message.senderId !== userId) {
      throw new ForbiddenException({
        message: 'Only the person who sent a message can change it for everyone',
        code: 'NOT_YOUR_MESSAGE',
      });
    }
    return message;
  }

  /**
   * Live chat's checks on a message's text (docs/features/chat.md): the
   * phrase filter, the pace, the link policy. A photo's empty caption is only paced.
   */
  private async checkedText(senderId: string, text: string): Promise<string> {
    const phraseMatches = text ? await this.bannedPhrases.match(text) : [];
    if (phraseMatches.some((match) => match.severity === 'REJECT')) {
      throw new BadRequestException({
        message: "This message can't be sent",
        code: 'MESSAGE_BLOCKED',
      });
    }
    const retryAfterMs = await this.rateLimit.take(
      `ratelimit:dm:${senderId}`,
      DIRECT_MESSAGE_RATE_LIMIT,
    );
    if (retryAfterMs > 0) {
      throw new HttpException(
        { message: 'Slow down a little', code: 'RATE_LIMITED', retryAfterMs },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (hasDisallowedLink(text, this.linkDomains)) {
      throw new BadRequestException({
        message: "Links to other sites can't be sent",
        code: 'LINK_NOT_ALLOWED',
      });
    }
    return phraseMatches.length > 0 ? this.bannedPhrases.mask(text) : text;
  }

  /** One conversation, oldest first - see ConversationHistoryQueryDto. Gone for someone the other side blocked. */
  async history(
    userId: string,
    otherId: string,
    query: ConversationHistoryQueryDto,
  ): Promise<ConversationHistory> {
    assertNotSelf(userId, otherId);
    const [user, blockedByOther] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: otherId },
        select: PERSON_SELECT,
      }),
      this.social.isBlockedByViewer(otherId, userId),
    ]);
    if (!user || blockedByOther) throw new NotFoundException('User not found');

    const [rows, canMessage] = await Promise.all([
      this.prisma.directMessage.findMany({
        where: {
          conversation: pairOf(userId, otherId),
          id: { lt: query.before },
          ...visibleTo(userId),
        },
        // Newest first to pick the window; handed out oldest first.
        orderBy: { id: 'desc' },
        take: query.limit + 1,
        select: MESSAGE_SELECT,
      }),
      this.access(userId, otherId),
    ]);
    return {
      user,
      canMessage: canMessage !== null,
      messages: rows.slice(0, query.limit).reverse(),
      hasEarlier: rows.length > query.limit,
    };
  }

  /** Everything [partnerId] sent this reader so far is read - the partner's app shows "Seen". */
  async markRead(readerId: string, partnerId: string): Promise<{ ok: true; unreadCount: number }> {
    const readAt = new Date();
    const { count } = await this.prisma.directMessage.updateMany({
      where: { recipientId: readerId, senderId: partnerId, readAt: null },
      data: { readAt },
    });
    const unreadCount = await this.unreadTotal(readerId);
    if (count > 0) {
      this.events.emit(DomainEvents.DirectMessagesRead, {
        readerId,
        partnerId,
        readAt,
        readerUnreadCount: unreadCount,
      } satisfies DirectMessagesReadPayload);
    }
    return { ok: true, unreadCount };
  }

  // The pair's one conversation moves to the top of both inboxes.
  private store(
    senderId: string,
    recipientId: string,
    text: string,
    imageUrl: string | null,
    clientId?: string,
    streamId?: string,
    productId?: string,
  ) {
    const pair = pairOf(senderId, recipientId);
    return this.prisma.$transaction(async (tx) => {
      const conversation = await tx.conversation.upsert({
        where: { userAId_userBId: pair },
        create: pair,
        update: { lastMessageAt: new Date() },
        select: { id: true },
      });
      return tx.directMessage.create({
        data: {
          conversationId: conversation.id,
          senderId,
          recipientId,
          text,
          clientId,
          ...(imageUrl && { imageUrl }),
          ...(streamId && { streamId }),
          ...(productId && { productId }),
        },
        select: MESSAGE_SELECT,
      });
    });
  }

  /**
   * Whether [senderId] may write to [recipientId] now: friends (following each
   * other), or a shop - the recipient sells, or the sender sells and the
   * recipient wrote to them before. Never with anyone blocked either way. A
   * paused or revoked seller is back to friends only; the history stays.
   */
  private async access(senderId: string, recipientId: string): Promise<MessageAccess | null> {
    if (await this.social.isFriend(senderId, recipientId)) return 'friends';
    if (await this.social.isBlockedEitherWay(senderId, recipientId)) return null;
    return (await this.shopAccessAmong(senderId, [recipientId])).has(recipientId) ? 'shop' : null;
  }

  // Of [partnerIds] (none blocked either way, none friends), whom [userId] may write to as a shop.
  private async shopAccessAmong(userId: string, partnerIds: string[]): Promise<Set<string>> {
    if (partnerIds.length === 0) return new Set();
    const [selling, wrote] = await Promise.all([
      this.prisma.sellerProfile.findMany({
        where: { userId: { in: [userId, ...partnerIds] }, ...SELLING },
        select: { userId: true },
      }),
      this.prisma.directMessage.groupBy({
        by: ['senderId'],
        where: { recipientId: userId, senderId: { in: partnerIds } },
      }),
    ]);
    const sellerIds = new Set(selling.map((row) => row.userId));
    const wroteIds = new Set(wrote.map((row) => row.senderId));
    return new Set(
      partnerIds.filter((id) => sellerIds.has(id) || (sellerIds.has(userId) && wroteIds.has(id))),
    );
  }

  // A product card: one of the two people's products that buyers may see now.
  private async assertProduct(productId: string, senderId: string, recipientId: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, sellerId: { in: [senderId, recipientId] }, ...BUYER_VISIBLE },
      select: { id: true },
    });
    if (!product) {
      throw new BadRequestException({
        message: 'This product is no longer available',
        code: 'PRODUCT_NOT_AVAILABLE',
      });
    }
  }

  private async takeShopToken(senderId: string) {
    const retryAfterMs = await this.rateLimit.take(
      `ratelimit:dm-shop:${senderId}`,
      DIRECT_MESSAGE_SHOP_RATE_LIMIT,
    );
    if (retryAfterMs > 0) {
      throw new HttpException(
        {
          message: "You've sent a lot of messages to shops - try again in a little while",
          code: 'RATE_LIMITED',
          retryAfterMs,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private findSent(senderId: string, clientId: string): Promise<DirectMessageSnapshot | null> {
    return this.prisma.directMessage.findUnique({
      where: { senderId_clientId: { senderId, clientId } },
      select: MESSAGE_SELECT,
    });
  }

  // A clientId names one message: reusing it for someone else is the app's mistake.
  private resent(earlier: DirectMessageSnapshot, recipientId: string): DirectMessageSnapshot {
    if (earlier.recipientId !== recipientId) {
      throw new BadRequestException({
        message: 'That message id is already used',
        code: 'CLIENT_ID_REUSED',
      });
    }
    return earlier;
  }

  private unreadTotal(userId: string): Promise<number> {
    return this.prisma.directMessage.count({
      // A blocked conversation is hidden, so it can't be opened to clear its count.
      where: {
        recipientId: userId,
        hiddenByRecipient: false,
        readAt: null,
        sender: notBlockedEitherWayWith(userId),
      },
    });
  }
}

/** The pair's one conversation row: the smaller id is always userA. */
function pairOf(userId: string, otherId: string): { userAId: string; userBId: string } {
  return userId < otherId
    ? { userAId: userId, userBId: otherId }
    : { userAId: otherId, userBId: userId };
}

// Kept as NOT_FRIENDS, the code apps already know to lock the composer with.
function notAllowed(): ForbiddenException {
  return new ForbiddenException({
    message: 'You can message each other once you follow each other',
    code: 'NOT_FRIENDS',
  });
}

function assertNotSelf(userId: string, otherId: string): void {
  if (userId === otherId) {
    throw new BadRequestException({
      message: "You can't message yourself",
      code: 'CANNOT_MESSAGE_SELF',
    });
  }
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
