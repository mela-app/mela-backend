import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { AlertScope, RoomBanScope, StreamLayout } from '@prisma/client';
import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import { AccessTokenClaims } from '../auth/auth.types';
import { WatchTicketService } from '../auth/watch-ticket.service';
import { ChatMessageView, ChatSendError, ChatService } from '../chat/chat.service';
import { ChatDeleteDto, ChatSendDto, LikeSendDto } from '../chat/dto/chat-events.dto';
import { LikesService } from '../chat/likes.service';
import {
  AccountDeletedPayload,
  AccountIdentityLinkedPayload,
  AdminAlertSentPayload,
  AppReleaseChangedPayload,
  ChatMessageDeletedPayload,
  ChatMessagePinnedPayload,
  ChatMessageUnpinnedPayload,
  LiveBoardChangedPayload,
  LiveShowcaseView,
  ProductWantedPayload,
  ShowcaseChangedPayload,
  DataClearedPayload,
  DataResetPayload,
  DirectMessageErasedPayload,
  DirectMessageEditedPayload,
  DirectMessageDeletedPayload,
  DirectMessagesHiddenPayload,
  DirectMessageSentPayload,
  UserProfileUpdatedPayload,
  DirectMessagesReadPayload,
  DomainEvents,
  GuestJoinedPayload,
  GuestMicForceMuteChangedPayload,
  GuestPlacement,
  GuestPlacementChangedPayload,
  GuestRemovedPayload,
  GuestRequestAcceptedPayload,
  GuestRequestCancelledPayload,
  GuestRequestCreatedPayload,
  GuestRequestRejectedPayload,
  GuestSpotlightChangedPayload,
  LiveAccessRevokedPayload,
  ModeratorGrantedPayload,
  ModeratorRevokedPayload,
  ModeratorUpdatedPayload,
  NotificationCreatedPayload,
  PresenceChangedPayload,
  RecordingPermissionChangedPayload,
  RoomBanCreatedPayload,
  RoomChatMuteChangedPayload,
  StreamEndedPayload,
  StreamLayoutChangedPayload,
  StreamRecordingChangedPayload,
  StreamLockedPayload,
  StreamUnlockedPayload,
  UserSessionsRevokedPayload,
  UserDevicesRemovedPayload,
  UserSuspendedPayload,
} from '../common/events/domain-events';
import { boardOf, LiveBoard } from '../live-board/live-board.service';
import { ShowcaseColumns } from '../showcase/showcase-view';
import { ShowcaseService } from '../showcase/showcase.service';
import { LivePresenceService } from '../common/presence/live-presence.service';
import { KeyedThrottle } from '../common/throttle/keyed-throttle';
import { ModeratorsService } from '../moderators/moderators.service';
import { RecordingPermissionsService } from '../recording-permissions/recording-permissions.service';
import { RoomBansService } from '../room-bans/room-bans.service';
import { RoomChatMutesService } from '../room-chat-mutes/room-chat-mutes.service';
import { SocialService } from '../social/social.service';
import { StreamsService } from '../streams/streams.service';
import { ActivityStatusService } from '../direct-messages/activity-status.service';
import { GuestMovingDto } from './dto/guest-moving.dto';
import { DirectTypingDto, PresenceStateDto, PresenceWatchDto } from './dto/presence.dto';
import { HostAwayDto, HostJoinDto, HostPauseDto, StreamRoomDto } from './dto/stream-room.dto';

const VIEWER_COUNT_THROTTLE_MS = 2000;
// Faster than viewer counts: likes should feel alive, and each update is one small number.
const LIKES_THROTTLE_MS = 1000;
// A busy live's arrivals come out as one "X and N others joined" at a time.
const ARRIVALS_THROTTLE_MS = 1500;
// "I want this" counts sent to the seller, per product.
const WANTS_THROTTLE_MS = 500;
// A dragged tile's position, about ten times a second - enough to look like it's following a finger.
const GUEST_MOVE_THROTTLE_MS = 100;
// "Typing..." is passed on at most this often per pair; the app clears it after a few quiet seconds.
const TYPING_THROTTLE_MS = 2000;
// How long a socket's right to arrange a stage is trusted before it's checked again.
const ARRANGE_CHECK_TTL_MS = 10_000;
// What the share page's player shows of the chat so far.
const WATCH_CHAT_SNAPSHOT = 30;
// All a watch-only socket may ask; anything else is refused before any handler runs.
const WATCH_ONLY_EVENTS = new Set(['stream:watch', 'stream:leave']);

interface SocketData {
  userId: string;
  // The signed-in device (session) it belongs to - none for the share page's player.
  sessionId?: string;
  viewingStreamId?: string;
  hostingStreamId?: string;
  // Set for the share page's player without an account: the one live its ticket is for.
  watchOnly?: { streamId: string };
  // A drag sends many moves: the right to arrange a stage is checked once, then trusted a while.
  arranging?: { streamId: string; until: number };
  // The app is in the background: connected, but not "online" (presence:state).
  away?: boolean;
  // Mela staff (streams/staff-watch.ts), worked out on the first stream:join.
  staffWatcher?: boolean;
  // The live this socket watches unseen, as staff: not counted, not announced, can't take part.
  hiddenIn?: string;
}

type AuthedSocket = Socket & { data: SocketData };

export type RealtimeError =
  | 'INVALID_PAYLOAD'
  | 'STREAM_NOT_LIVE'
  | 'NOT_HOST'
  | 'NOT_IN_ROOM'
  | 'NOT_ALLOWED'
  | 'NOT_FOUND'
  | 'UNAVAILABLE'
  | ChatSendError;
export interface RoomState {
  viewerCount: number;
  layout: StreamLayout;
  hostAway: boolean;
  paused: boolean;
  likeCount: number;
  // Who moderates the live: their messages carry a badge, and other moderators can't act on them.
  moderatorIds: string[];
  // The live's board, for whoever arrives after it went up - null: none.
  board: LiveBoard | null;
  // The product shown now (null: none), and how many the live has shown (the 🛍 list).
  showcase: LiveShowcaseView | null;
  shownCount: number;
  // Who can record, for everyone (Stream.recordingAllowed); see canRecord for the joiner.
  recordingAllowed: boolean;
}
// Only about the joiner themselves - resent on every join, so a reconnect
// catches up on a mute that started or lifted while they were offline.
export interface SelfRoomState {
  chatMuted: boolean;
  // While muted, null means until the live ends.
  chatMutedUntil: Date | null;
  // They may record this live (everyone may, or the host let them); otherwise
  // the app keeps it out of recordings.
  canRecord: boolean;
  // The host let this viewer in particular - apart from RoomState.recordingAllowed.
  selfCanRecord: boolean;
}
type Failure = { ok: false; error: RealtimeError; retryAfterMs?: number };
export type Ack = { ok: true } | Failure;
export type RoomAck = ({ ok: true } & RoomState) | Failure;
// Someone's online / last seen, or hidden (either person turned activity status off, or a block).
export type PresenceWatchAck =
  { ok: true; hidden: boolean; online: boolean; lastSeenAt: string | null } | Failure;
export type ViewerRoomAck = ({ ok: true } & RoomState & SelfRoomState) | Failure;
export type WatchRoomAck = ({ ok: true } & RoomState & { messages: ChatMessageView[] }) | Failure;
export type ChatAck = { ok: true; message: ChatMessageView } | Failure;
export type LikeAck = { ok: true; total: number } | Failure;

/**
 * The app's one realtime connection: auth, each user's private room, stream
 * rooms with unique-viewer presence, host heartbeats, "away" and "paused"
 * state, chat and likes, and relays of stream lifecycle events. Every client
 * request is acknowledged. See docs/features/realtime.md and chat.md.
 */
@WebSocketGateway()
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(RealtimeGateway.name);
  private readonly viewerCounts = new KeyedThrottle(VIEWER_COUNT_THROTTLE_MS, (streamId) =>
    this.flushViewerCount(streamId),
  );
  private readonly likeTotals = new KeyedThrottle(LIKES_THROTTLE_MS, (streamId) =>
    this.flushLikes(streamId),
  );
  private readonly arrivals = new KeyedThrottle(ARRIVALS_THROTTLE_MS, (streamId) =>
    this.flushArrivals(streamId),
  );
  private readonly wantCounts = new KeyedThrottle(WANTS_THROTTLE_MS, (key) => this.flushWants(key));
  // Per live and product: the latest "I want this" count not yet sent to the seller.
  private readonly pendingWants = new Map<string, ProductWantedPayload>();
  // Per live: the latest arrival not yet announced, and how many more came with them.
  private readonly pendingArrivals = new Map<string, { userId: string; others: number }>();
  // Who this node last said was online - so an unchanged state isn't announced again.
  private readonly onlineNow = new Set<string>();
  private readonly typingSentAt = new Map<string, number>();
  private readonly guestMoves = new KeyedThrottle(GUEST_MOVE_THROTTLE_MS, (key) =>
    this.flushGuestMove(key),
  );
  // Per live and guest: where their tile is mid-drag, and the socket dragging it.
  private readonly pendingMoves = new Map<
    string,
    { streamId: string; userId: string; placement: GuestPlacement; fromSocketId: string }
  >();

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    private readonly auth: AuthService,
    private readonly streams: StreamsService,
    private readonly presence: LivePresenceService,
    private readonly chat: ChatService,
    private readonly likes: LikesService,
    private readonly roomBans: RoomBansService,
    private readonly roomChatMutes: RoomChatMutesService,
    private readonly moderators: ModeratorsService,
    private readonly watchTickets: WatchTicketService,
    private readonly recordingPermissions: RecordingPermissionsService,
    private readonly social: SocialService,
    private readonly activityStatus: ActivityStatusService,
    private readonly showcase: ShowcaseService,
  ) {}

  // Middleware runs before a connection is accepted, so no event can arrive
  // from a socket that hasn't been authenticated yet.
  afterInit(server: Server) {
    server.use((socket, next) => {
      this.authenticate(socket as AuthedSocket).then(
        () => next(),
        () => next(new Error('unauthorized')),
      );
    });
  }

  handleConnection(socket: AuthedSocket) {
    if (socket.data.watchOnly) {
      socket.use(([event, ...args], next) => {
        if (WATCH_ONLY_EVENTS.has(event)) return next();
        const ack: unknown = args[args.length - 1];
        if (typeof ack === 'function') ack(fail('NOT_ALLOWED'));
      });
      return;
    }
    // Private channel: forced sign-out now, notifications and moderator grants later.
    void socket.join(userRoom(socket.data.userId));
    // One device's own channel: signing just that device out closes it.
    if (socket.data.sessionId) void socket.join(sessionRoom(socket.data.sessionId));
    void this.refreshPresence(socket.data.userId);
  }

  // A host's heartbeat just stops; the sweeper gives them the grace window to come back.
  async handleDisconnect(socket: AuthedSocket) {
    try {
      await this.leaveViewing(socket);
    } catch (error) {
      this.logger.warn(`Could not remove ${socket.id} from its live: ${error}`);
    }
    if (!socket.data.watchOnly) await this.refreshPresence(socket.data.userId);
  }

  // Online is "the app is open in front" (docs/features/messages.md): a
  // backgrounded app keeps its connection, so it says when it goes and comes back.
  @SubscribeMessage('presence:state')
  async onPresenceState(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<Ack> {
    const request = await parse(PresenceStateDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    socket.data.away = request.away;
    await this.refreshPresence(socket.data.userId);
    return { ok: true };
  }

  // The conversation open on this device: its partner's online / last seen,
  // and changes as they happen - when both people show their activity.
  @SubscribeMessage('presence:watch')
  async onPresenceWatch(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<PresenceWatchAck> {
    const request = await parse(PresenceWatchDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    // One at a time: the open conversation.
    for (const room of [...socket.rooms]) {
      if (room.startsWith(PRESENCE_ROOM_PREFIX)) await socket.leave(room);
    }
    const visible = await this.activityStatus.visibleTo(socket.data.userId, request.userId);
    if (!visible) return { ok: true, hidden: true, online: false, lastSeenAt: null };
    await socket.join(presenceRoom(request.userId));
    return {
      ok: true,
      hidden: false,
      online: await this.isOnline(request.userId),
      lastSeenAt: visible.lastSeenAt?.toISOString() ?? null,
    };
  }

  @SubscribeMessage('presence:unwatch')
  async onPresenceUnwatch(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<Ack> {
    const request = await parse(PresenceWatchDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    await socket.leave(presenceRoom(request.userId));
    return { ok: true };
  }

  // "Typing..." in a private conversation, passed to the other person's
  // devices - never stored. Their app clears it after a few quiet seconds.
  @SubscribeMessage('dm:typing')
  async onDirectTyping(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<Ack> {
    const request = await parse(DirectTypingDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    const senderId = socket.data.userId;
    const key = `${senderId}:${request.userId}`;
    const now = Date.now();
    if (request.typing) {
      const last = this.typingSentAt.get(key);
      if (last !== undefined && now - last < TYPING_THROTTLE_MS) return { ok: true };
      if (this.typingSentAt.size > 10_000) this.typingSentAt.clear();
      this.typingSentAt.set(key, now);
    } else {
      this.typingSentAt.delete(key);
    }
    if (!(await this.activityStatus.canSignalTyping(senderId, request.userId))) return { ok: true };
    this.server
      .to(userRoom(request.userId))
      .emit('dm:typing', { userId: senderId, typing: request.typing });
    return { ok: true };
  }

  @SubscribeMessage('stream:join')
  async onStreamJoin(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<ViewerRoomAck> {
    const request = await parse(StreamRoomDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    const live = await this.streams.findLive(request.streamId);
    if (!live) return fail('STREAM_NOT_LIVE');
    // Staff watch unseen (streams/staff-watch.ts): whatever bans, blocks or visibility.
    const hidden = live.hostId !== socket.data.userId && (await this.isStaffWatcher(socket));
    if (!hidden) {
      if (await this.roomBans.isBanned(live.hostId, socket.data.userId, live.id)) {
        return fail('NOT_ALLOWED');
      }
      // Blocked either way with the host (plan §6.4).
      if (await this.social.isBlockedEitherWay(live.hostId, socket.data.userId)) {
        return fail('NOT_ALLOWED');
      }
      // A followers' or friends' live (docs/features/streams.md).
      if (!(await this.streams.canWatch(live, socket.data.userId))) {
        return fail('NOT_ALLOWED');
      }
    }

    // One live per socket: switching lives leaves the previous one.
    if (socket.data.viewingStreamId !== live.id) {
      await this.leaveViewing(socket);
      socket.data.viewingStreamId = live.id;
      await socket.join(streamRoom(live.id));
    }
    socket.data.hiddenIn = hidden ? live.id : undefined;
    // The host watching from another device isn't one of their own viewers;
    // nor is staff watching unseen - not counted, listed or announced.
    if (live.hostId !== socket.data.userId && !hidden) {
      const { arrived } = await this.presence.addViewer(live.id, socket.data.userId, socket.id);
      this.viewerCounts.schedule(live.id);
      if (arrived) void this.announceArrival(live.id, socket.data.userId);
    }
    const [state, chatMute, canRecord] = await Promise.all([
      this.roomState(live),
      this.roomChatMutes.findActive(live.id, socket.data.userId),
      this.recordingPermissions.isAllowed(live.id, socket.data.userId),
    ]);
    return {
      ok: true,
      ...state,
      chatMuted: chatMute !== null,
      chatMutedUntil: chatMute?.expiresAt ?? null,
      // Everyone, by the live's setting, or this viewer, allowed by the host;
      // apart too (recordingAllowed, selfCanRecord) for apps that follow each.
      canRecord: live.recordingAllowed || canRecord,
      selfCanRecord: canRecord,
    };
  }

  @SubscribeMessage('stream:leave')
  async onStreamLeave(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<Ack> {
    const request = await parse(StreamRoomDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    if (socket.data.viewingStreamId === request.streamId) await this.leaveViewing(socket);
    return { ok: true };
  }

  // The share page's player without an account (docs/features/share.md): the
  // live's public updates and its chat so far. Counted as a viewer, never
  // announced or listed; the room carries nothing private.
  @SubscribeMessage('stream:watch')
  async onStreamWatch(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<WatchRoomAck> {
    const request = await parse(StreamRoomDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    if (socket.data.watchOnly?.streamId !== request.streamId) return fail('NOT_ALLOWED');
    const live = await this.streams.findLive(request.streamId);
    if (!live) return fail('STREAM_NOT_LIVE');
    if (socket.data.viewingStreamId !== live.id) {
      socket.data.viewingStreamId = live.id;
      await socket.join(streamRoom(live.id));
      await this.presence.addViewer(live.id, socket.data.userId, socket.id);
      this.viewerCounts.schedule(live.id);
    }
    const [state, chat] = await Promise.all([
      this.roomState(live),
      this.chat.history(live.id, { limit: WATCH_CHAT_SNAPSHOT }).catch(() => ({ messages: [] })),
    ]);
    return { ok: true, ...state, messages: chat.messages };
  }

  @SubscribeMessage('stream:host_join')
  async onHostJoin(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<RoomAck> {
    const request = await parse(HostJoinDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    const live = await this.streams.findLive(request.streamId);
    if (!live) return fail('STREAM_NOT_LIVE');
    if (live.hostId !== socket.data.userId) return fail('NOT_HOST');

    socket.data.hostingStreamId = live.id;
    await socket.join(streamRoom(live.id));
    // Before the heartbeat, which gives a paused host the longer grace window.
    if (request.paused !== undefined) await this.announcePaused(live.id, request.paused);
    await this.presence.touchHost(live.id);
    await this.announceHostAway(live.id, request.away ?? false);
    return { ok: true, ...(await this.roomState(live)) };
  }

  // Also how a host who was offline learns their live was ended meanwhile.
  @SubscribeMessage('stream:host_heartbeat')
  async onHostHeartbeat(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<Ack> {
    const request = await parse(StreamRoomDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    if (socket.data.hostingStreamId !== request.streamId) return fail('NOT_HOST');
    if (!(await this.isStillLive(socket, request.streamId))) return fail('STREAM_NOT_LIVE');
    await this.presence.touchHost(request.streamId);
    return { ok: true };
  }

  @SubscribeMessage('stream:host_away')
  async onHostAway(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<Ack> {
    const request = await parse(HostAwayDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    if (socket.data.hostingStreamId !== request.streamId) return fail('NOT_HOST');
    if (!request.away) {
      // Coming back is a sign of life: without it, a host returning just
      // before the grace window closes would be swept before their next beat.
      if (!(await this.isStillLive(socket, request.streamId))) return fail('STREAM_NOT_LIVE');
      await this.presence.touchHost(request.streamId);
    }
    await this.announceHostAway(request.streamId, request.away);
    return { ok: true };
  }

  // The host's app turns the camera and microphone off; viewers see a pause screen.
  @SubscribeMessage('stream:host_pause')
  async onHostPause(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<Ack> {
    const request = await parse(HostPauseDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    if (socket.data.hostingStreamId !== request.streamId) return fail('NOT_HOST');
    if (!(await this.isStillLive(socket, request.streamId))) return fail('STREAM_NOT_LIVE');
    await this.announcePaused(request.streamId, request.paused);
    // Re-arms the heartbeat with the grace window that now applies.
    await this.presence.touchHost(request.streamId);
    return { ok: true };
  }

  // Anyone in the live - viewer or host - can chat (plan §5).
  @SubscribeMessage('chat:send')
  async onChatSend(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<ChatAck> {
    const request = await parse(ChatSendDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    const room = streamRoom(request.streamId);
    // Rooms are emptied when a live ends, so this also refuses an ended live.
    if (!socket.rooms.has(room)) return fail('NOT_IN_ROOM');
    // A message would show staff who are watching unseen.
    if (socket.data.hiddenIn === request.streamId) return fail('NOT_ALLOWED');
    try {
      // Looked up first: a message that can't be kept from them isn't sent at all.
      const hidden = await this.blockedRoomsOf(socket.data.userId);
      const result = await this.chat.send(
        request.streamId,
        socket.data.userId,
        request.text ?? '',
        request.clientId,
        request.imageKey,
      );
      if (!result.ok) return fail(result.error, result.retryAfterMs);
      // The sender has it in this answer; everyone else, their other devices
      // included, by broadcast - but nobody blocked either way with them.
      if (!result.resent) {
        const others = socket.to(room);
        (hidden.length > 0 ? others.except(hidden) : others).emit('chat:new', result.message);
      }
      return { ok: true, message: result.message };
    } catch (error) {
      this.logger.warn(`Chat message for ${request.streamId} failed: ${error}`);
      return fail('UNAVAILABLE');
    }
  }

  @SubscribeMessage('like:send')
  async onLikeSend(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<LikeAck> {
    const request = await parse(LikeSendDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    if (!socket.rooms.has(streamRoom(request.streamId))) return fail('NOT_IN_ROOM');
    // Likes count what viewers think; a host liking their own live doesn't,
    // and staff watching unseen would show.
    if (socket.data.hostingStreamId === request.streamId) return fail('NOT_ALLOWED');
    if (socket.data.hiddenIn === request.streamId) return fail('NOT_ALLOWED');
    try {
      const result = await this.likes.add(request.streamId, socket.data.userId, request.count);
      if (!result.ok) return fail(result.error, result.retryAfterMs);
      this.likeTotals.schedule(request.streamId);
      return { ok: true, total: result.total };
    } catch (error) {
      this.logger.warn(`Likes for ${request.streamId} failed: ${error}`);
      return fail('UNAVAILABLE');
    }
  }

  // Only the host or a delegated moderator deletes a message (plan §6.9).
  @SubscribeMessage('chat:delete')
  async onChatDelete(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<Ack> {
    const request = await parse(ChatDeleteDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    const room = streamRoom(request.streamId);
    if (!socket.rooms.has(room)) return fail('NOT_IN_ROOM');
    try {
      const result = await this.chat.delete(
        request.streamId,
        request.messageId,
        socket.data.userId,
      );
      if (!result.ok) return fail(result.error);
      // Broadcast happens off the chat_message.deleted domain event, not here
      // (handleChatMessageDeleted below) - keeps every path that can delete a
      // message, socket or otherwise, in sync with what viewers see.
      return { ok: true };
    } catch (error) {
      this.logger.warn(`Chat delete for ${request.streamId} failed: ${error}`);
      return fail('UNAVAILABLE');
    }
  }

  // Emitted by StreamsService via the domain event bus - StreamsModule never
  // imports this module (plan §4.1 / docs/features/events.md).
  @OnEvent(DomainEvents.StreamEnded)
  handleStreamEnded(payload: StreamEndedPayload) {
    const room = streamRoom(payload.streamId);
    this.viewerCounts.cancel(payload.streamId);
    this.likeTotals.cancel(payload.streamId);
    this.arrivals.cancel(payload.streamId);
    this.pendingArrivals.delete(payload.streamId);
    this.server.to(room).emit('stream_ended', payload);
    this.server.in(room).socketsLeave(room);
  }

  // Written, edited, moved or taken down - everyone in the live, the web player too.
  @OnEvent(DomainEvents.LiveBoardChanged)
  handleLiveBoardChanged(payload: LiveBoardChangedPayload) {
    this.server
      .to(streamRoom(payload.streamId))
      .emit('stream:board', { streamId: payload.streamId, board: payload.board });
  }

  // The product shown in the live changed - everyone in it, the web player too.
  @OnEvent(DomainEvents.ShowcaseChanged)
  handleShowcaseChanged(payload: ShowcaseChangedPayload) {
    this.server.to(streamRoom(payload.streamId)).emit('stream:showcase', {
      streamId: payload.streamId,
      showcase: payload.showcase,
      shownCount: payload.shownCount,
    });
  }

  // "I want this" counts reach the seller only, at most a few times a second per product.
  @OnEvent(DomainEvents.ProductWanted)
  handleProductWanted(payload: ProductWantedPayload) {
    const key = `${payload.streamId}:${payload.productId}`;
    const pending = this.pendingWants.get(key);
    if (!pending || pending.count < payload.count) this.pendingWants.set(key, payload);
    this.wantCounts.schedule(key);
  }

  private flushWants(key: string): void {
    const wanted = this.pendingWants.get(key);
    if (!wanted) return;
    this.pendingWants.delete(key);
    this.server.to(userRoom(wanted.sellerId)).emit('stream:wants', {
      streamId: wanted.streamId,
      productId: wanted.productId,
      count: wanted.count,
    });
  }

  @OnEvent(DomainEvents.StreamLayoutChanged)
  handleStreamLayoutChanged(payload: StreamLayoutChangedPayload) {
    this.server.to(streamRoom(payload.streamId)).emit('stream:layout_changed', payload);
  }

  // Their sessions are ended as well (AuthService), so reconnecting fails the handshake.
  @OnEvent(DomainEvents.UserSuspended)
  handleUserSuspended(payload: UserSuspendedPayload) {
    this.server.in(userRoom(payload.userId)).disconnectSockets(true);
  }

  @OnEvent(DomainEvents.UserSessionsRevoked)
  handleUserSessionsRevoked(payload: UserSessionsRevokedPayload) {
    this.server.in(userRoom(payload.userId)).disconnectSockets(true);
  }

  // The person signed some of their devices out (Settings › Devices): only those
  // close; reconnecting fails the handshake, so the app goes back to sign-in.
  @OnEvent(DomainEvents.UserDevicesRemoved)
  handleUserDevicesRemoved(payload: UserDevicesRemovedPayload) {
    if (payload.sessionIds.length === 0) return;
    this.server.in(payload.sessionIds.map(sessionRoom)).disconnectSockets(true);
  }

  // The email's owner took over an account they never made: whoever did is out.
  @OnEvent(DomainEvents.AccountIdentityLinked)
  handleAccountIdentityLinked(payload: AccountIdentityLinkedPayload) {
    if (payload.passwordRemoved) this.server.in(userRoom(payload.userId)).disconnectSockets(true);
  }

  // A super admin signed everyone else out, or removed every other account.
  @OnEvent(DomainEvents.DataCleared)
  handleDataCleared(payload: DataClearedPayload) {
    if (payload.signedOut) this.server.except(userRoom(payload.actorId)).disconnectSockets(true);
  }

  @OnEvent(DomainEvents.DataReset)
  handleDataReset(payload: DataResetPayload) {
    this.server.except(userRoom(payload.actorId)).disconnectSockets(true);
  }

  // Before stream_ended, which empties the room (plan §6.8).
  @OnEvent(DomainEvents.StreamLocked)
  handleStreamLocked(payload: StreamLockedPayload) {
    this.server
      .to(streamRoom(payload.streamId))
      .emit('stream:locked', { streamId: payload.streamId, reason: payload.reason });
  }

  // The live stays over, so its room is empty: only the host has anything to update.
  @OnEvent(DomainEvents.StreamUnlocked)
  handleStreamUnlocked(payload: StreamUnlockedPayload) {
    if (!payload.hostId) return;
    this.server
      .to(userRoom(payload.hostId))
      .emit('stream:unlocked', { streamId: payload.streamId });
  }

  @OnEvent(DomainEvents.AdminAlertSent)
  handleAdminAlertSent(payload: AdminAlertSentPayload) {
    const alert = {
      id: payload.alertId,
      scope: payload.scope,
      streamId: payload.streamId,
      message: payload.message,
      severity: payload.severity,
      createdAt: payload.createdAt,
    };
    if (payload.scope === AlertScope.STREAM && payload.streamId) {
      this.server.to(streamRoom(payload.streamId)).emit('admin:alert', alert);
    } else {
      this.server.emit('admin:alert', alert);
    }
  }

  // Every open app asks again whether it's up to date (docs/features/app-updates.md).
  @OnEvent(DomainEvents.AppReleaseChanged)
  handleAppReleaseChanged(payload: AppReleaseChangedPayload) {
    this.server.emit('app:update', { platform: payload.platform });
  }

  /**
   * Devices an alert would reach right now: every connected app, or one
   * live's room - on every API instance (the Redis adapter asks the others).
   */
  async connectedCount(streamId?: string): Promise<number> {
    const sockets = streamId
      ? await this.server.in(streamRoom(streamId)).allSockets()
      : await this.server.allSockets();
    return sockets.size;
  }

  // Viewers of a stopped API instance were removed: their lives' counts changed.
  @OnEvent(DomainEvents.PresenceChanged)
  handlePresenceChanged(payload: PresenceChangedPayload) {
    for (const streamId of payload.streamIds) this.viewerCounts.schedule(streamId);
  }

  // Broadcasts for every path that can delete a message (plan §6.9) - socket, or a future REST/admin one.
  @OnEvent(DomainEvents.ChatMessageDeleted)
  handleChatMessageDeleted(payload: ChatMessageDeletedPayload) {
    this.server
      .to(streamRoom(payload.streamId))
      .emit('chat:deleted', { streamId: payload.streamId, messageId: payload.messageId });
  }

  @OnEvent(DomainEvents.ChatMessagePinned)
  handleChatMessagePinned(payload: ChatMessagePinnedPayload) {
    this.server.to(streamRoom(payload.streamId)).emit('chat:pinned', payload);
  }

  @OnEvent(DomainEvents.ChatMessageUnpinned)
  handleChatMessageUnpinned(payload: ChatMessageUnpinnedPayload) {
    this.server.to(streamRoom(payload.streamId)).emit('chat:unpinned', payload);
  }

  // The user's own hosting changed (docs/features/hosting-restrictions.md):
  // the app reloads GET /me/hosting. Nothing about why - that's in the reload.
  @OnEvent(DomainEvents.HostingRestricted)
  handleHostingRestricted(payload: { userId: string }) {
    this.hostingChanged(payload.userId);
  }

  @OnEvent(DomainEvents.HostingRestrictionLifted)
  handleHostingLifted(payload: { userId: string }) {
    this.hostingChanged(payload.userId);
  }

  @OnEvent(DomainEvents.HostingRestrictionChanged)
  handleHostingChanged(payload: { userId: string }) {
    this.hostingChanged(payload.userId);
  }

  @OnEvent(DomainEvents.HostingAppealAnswered)
  handleHostingAppealAnswered(payload: { userId: string }) {
    this.hostingChanged(payload.userId);
  }

  // The user's own shop changed (docs/features/shop.md): the app reloads GET /me/seller.
  // Staff decided, or the person applied or edited on another of their phones.
  @OnEvent(DomainEvents.SellerDecided)
  @OnEvent(DomainEvents.SellerApplied)
  @OnEvent(DomainEvents.SellerUpdated)
  @OnEvent(DomainEvents.SellerCloseRequested)
  @OnEvent(DomainEvents.SellerCloseWithdrawn)
  @OnEvent(DomainEvents.SellerCloseDeclined)
  handleSellerDecided(payload: { userId: string }) {
    this.server.to(userRoom(payload.userId)).emit('seller:changed', {});
  }

  @OnEvent(DomainEvents.SellerLimitChanged)
  handleSellerLimitChanged(payload: { userId: string }) {
    this.server.to(userRoom(payload.userId)).emit('seller:changed', {});
  }

  // The seller's products changed - by staff, or by the seller on another
  // device: an open My shop reloads them.
  @OnEvent(DomainEvents.ProductModerated)
  @OnEvent(DomainEvents.ProductChanged)
  handleProductsChanged(payload: { sellerId: string }) {
    this.server.to(userRoom(payload.sellerId)).emit('products:changed', {});
  }

  private hostingChanged(userId: string) {
    this.server.to(userRoom(userId)).emit('hosting:changed', {});
  }

  // What a moderator may do reaches only their own sockets, on their private
  // room. Who moderates is the room's to know (stream:moderators).
  @OnEvent(DomainEvents.ModeratorGranted)
  handleModeratorGranted(payload: ModeratorGrantedPayload) {
    this.server.to(userRoom(payload.userId)).emit('moderator:granted', payload);
    void this.announceModerators(payload.streamId);
  }

  @OnEvent(DomainEvents.ModeratorUpdated)
  handleModeratorUpdated(payload: ModeratorUpdatedPayload) {
    this.server.to(userRoom(payload.userId)).emit('moderator:updated', payload);
  }

  @OnEvent(DomainEvents.ModeratorRevoked)
  handleModeratorRevoked(payload: ModeratorRevokedPayload) {
    this.server.to(userRoom(payload.userId)).emit('moderator:revoked', payload);
    void this.announceModerators(payload.streamId);
  }

  // See NotificationCreatedPayload's doc comment for why unread_count is a
  // delta, not a recomputed total - avoids a COUNT query per fan-out recipient.
  @OnEvent(DomainEvents.NotificationCreated)
  handleNotificationCreated(payload: NotificationCreatedPayload) {
    const room = userRoom(payload.recipientId);
    this.server.to(room).emit('notification:new', payload.notification);
    this.server.to(room).emit('notification:unread_count', { delta: 1 });
  }

  // Private, to whichever recipientIds GuestsService already computed (the
  // host + eligible moderators for a viewer's raised hand, or just the
  // invitee for a host's own invite) - plan §6.5. One wire event name either
  // way; the mobile client tells them apart by `initiatedBy`.
  @OnEvent(DomainEvents.GuestRequestCreated)
  handleGuestRequestCreated(payload: GuestRequestCreatedPayload) {
    for (const recipientId of payload.recipientIds) {
      this.server.to(userRoom(recipientId)).emit('guest_request:new', payload);
    }
  }

  // Private, to the newly-accepted guest's own sockets - carries fresh
  // publish credentials so their client can start broadcasting immediately.
  @OnEvent(DomainEvents.GuestRequestAccepted)
  handleGuestRequestAccepted(payload: GuestRequestAcceptedPayload) {
    this.server.to(userRoom(payload.userId)).emit('guest_request:accepted', payload);
  }

  @OnEvent(DomainEvents.GuestRequestRejected)
  handleGuestRequestRejected(payload: GuestRequestRejectedPayload) {
    this.server.to(userRoom(payload.userId)).emit('guest_request:rejected', payload);
  }

  @OnEvent(DomainEvents.GuestRequestCancelled)
  handleGuestRequestCancelled(payload: GuestRequestCancelledPayload) {
    for (const recipientId of payload.recipientIds) {
      this.server.to(userRoom(recipientId)).emit('guest_request:cancelled', payload);
    }
  }

  // Public - every viewer's UI adds a tile (plan §6.5).
  @OnEvent(DomainEvents.GuestJoined)
  handleGuestJoined(payload: GuestJoinedPayload) {
    this.server.to(streamRoom(payload.streamId)).emit('guest:joined', payload);
  }

  // Public `guest:removed` always fires (drop the tile); the removed guest's
  // own sockets ALSO get a private `you_were_removed` - but only for a
  // host/moderator-initiated removal, not a self-initiated "leave seat"
  // (they already know - plan §6.6).
  @OnEvent(DomainEvents.GuestRemoved)
  handleGuestRemoved(payload: GuestRemovedPayload) {
    this.server.to(streamRoom(payload.streamId)).emit('guest:removed', payload);
    if (payload.wasRemovedByHostOrModerator) {
      this.server.to(userRoom(payload.userId)).emit('you_were_removed', {
        streamId: payload.streamId,
        hostId: payload.hostId,
      });
    }
  }

  // A SESSION ban's reach is exactly one running live, so evict it at the
  // transport level too, not just by notifying the client to leave. A
  // HOST_PERMANENT ban has no single room to evict from here (stream:join's
  // isBanned check keeps them out of anything of this host's from now on);
  // the notification still carries hostId so a client already watching this
  // host can leave right away instead of waiting to be refused on rejoin.
  @OnEvent(DomainEvents.RoomBanCreated)
  handleRoomBanCreated(payload: RoomBanCreatedPayload) {
    const target = userRoom(payload.bannedUserId);
    if (payload.streamId) {
      this.server.in(target).socketsLeave(streamRoom(payload.streamId));
    }
    this.server.to(target).emit('force_disconnect', {
      hostId: payload.hostId,
      streamId: payload.streamId,
      scope: payload.scope,
    });
  }

  // A block between the host and someone in their live (plan §6.4): out of
  // the room at once. Whoever the host blocked hears it as a removal from
  // this live; someone who blocked the host is leaving on their own.
  @OnEvent(DomainEvents.LiveAccessRevoked)
  handleLiveAccessRevoked(payload: LiveAccessRevokedPayload) {
    const target = userRoom(payload.userId);
    this.server.in(target).socketsLeave(streamRoom(payload.streamId));
    if (payload.removedByHost) {
      this.server.to(target).emit('force_disconnect', {
        hostId: payload.hostId,
        streamId: payload.streamId,
        scope: RoomBanScope.SESSION,
      });
    }
  }

  // Private to the muted person (plan §6.7): their composer locks until
  // mutedUntil (null: the live's end) or chat:unmuted. The room isn't told.
  @OnEvent(DomainEvents.RoomChatMuteChanged)
  handleRoomChatMuteChanged(payload: RoomChatMuteChangedPayload) {
    const room = userRoom(payload.userId);
    if (payload.muted) {
      this.server
        .to(room)
        .emit('chat:muted', { streamId: payload.streamId, mutedUntil: payload.mutedUntil });
    } else {
      this.server.to(room).emit('chat:unmuted', { streamId: payload.streamId });
    }
  }

  // Public presence:audio_state, so every tile shows the mic as muted; the
  // guest also gets a private force_mute_audio telling their app to act.
  @OnEvent(DomainEvents.GuestMicForceMuteChanged)
  handleGuestMicForceMuteChanged(payload: GuestMicForceMuteChangedPayload) {
    const { streamId, userId, forceMuted } = payload;
    if (forceMuted) this.server.to(userRoom(userId)).emit('force_mute_audio', { streamId });
    this.server
      .to(streamRoom(streamId))
      .emit('presence:audio_state', { streamId, userId, forceMuted });
  }

  // Every stage moves the tile; null puts it back in the automatic column.
  @OnEvent(DomainEvents.GuestPlacementChanged)
  handleGuestPlacementChanged(payload: GuestPlacementChangedPayload) {
    const { streamId, userId, placement } = payload;
    // The drop is where the drag ends: no stale position may follow it.
    const key = moveKey(streamId, userId);
    this.guestMoves.cancel(key);
    this.pendingMoves.delete(key);
    this.server.to(streamRoom(streamId)).emit('guest:placed', { streamId, userId, placement });
  }

  // Every stage swaps who fills it; null gives the host the full stage again.
  @OnEvent(DomainEvents.GuestSpotlightChanged)
  handleGuestSpotlightChanged(payload: GuestSpotlightChangedPayload) {
    const { streamId, userId } = payload;
    this.server.to(streamRoom(streamId)).emit('guest:spotlight', { streamId, userId });
  }

  // A tile while it's being dragged (docs/features/guests.md): relayed to the
  // rest of the room - the latest position, at most every
  // GUEST_MOVE_THROTTLE_MS - and never stored. The drop saves it, through the API.
  @SubscribeMessage('guest:moving')
  async onGuestMoving(
    @ConnectedSocket() socket: AuthedSocket,
    @MessageBody() body: unknown,
  ): Promise<Ack> {
    const request = await parse(GuestMovingDto, body);
    if (!request) return fail('INVALID_PAYLOAD');
    const { streamId, userId, placement } = request;
    if (socket.data.viewingStreamId !== streamId && socket.data.hostingStreamId !== streamId) {
      return fail('NOT_IN_ROOM');
    }
    if (!(await this.mayArrange(socket, streamId))) return fail('NOT_ALLOWED');
    const key = moveKey(streamId, userId);
    this.pendingMoves.set(key, {
      streamId,
      userId,
      placement: { x: placement.x, y: placement.y, size: placement.size },
      fromSocketId: socket.id,
    });
    this.guestMoves.schedule(key);
    return { ok: true };
  }

  // The whole room: who can record changed for everyone (the host's live setting).
  @OnEvent(DomainEvents.StreamRecordingChanged)
  handleStreamRecordingChanged(payload: StreamRecordingChangedPayload) {
    this.server
      .to(streamRoom(payload.streamId))
      .emit('stream:recording', { streamId: payload.streamId, allowed: payload.allowed });
  }

  // Private to that viewer: their app lets recording through for this live, or blocks it again.
  @OnEvent(DomainEvents.RecordingPermissionChanged)
  handleRecordingPermissionChanged(payload: RecordingPermissionChangedPayload) {
    this.server
      .to(userRoom(payload.userId))
      .emit('recording:permission', { streamId: payload.streamId, allowed: payload.allowed });
  }

  // Turned activity status on or off: whoever follows theirs hears it's
  // hidden now, and their own app asks again for whoever it follows.
  @OnEvent(DomainEvents.UserProfileUpdated)
  handleActivityStatusChanged(payload: UserProfileUpdatedPayload) {
    if (!payload.fields.includes('showActivityStatus')) return;
    const room = presenceRoom(payload.userId);
    this.server.to(room).emit('presence:changed', {
      userId: payload.userId,
      hidden: true,
      online: false,
      lastSeenAt: null,
    });
    this.server.in(room).socketsLeave(room);
    this.server.to(userRoom(payload.userId)).emit('presence:refresh', {});
  }

  // Private to the two people (docs/features/messages.md): the recipient's
  // inbox and badge, and the sender's other devices.
  @OnEvent(DomainEvents.DirectMessageSent)
  handleDirectMessageSent(payload: DirectMessageSentPayload) {
    const { message, sender, recipient } = payload;
    const event = { message, sender, recipient };
    this.server.to(userRoom(message.recipientId)).emit('message:new', event);
    this.server.to(userRoom(message.senderId)).emit('message:new', event);
    this.server
      .to(userRoom(message.recipientId))
      .emit('message:unread_count', { count: payload.recipientUnreadCount });
  }

  // The partner's app shows "Seen"; the reader's other devices clear the conversation and the badge.
  @OnEvent(DomainEvents.DirectMessagesRead)
  handleDirectMessagesRead(payload: DirectMessagesReadPayload) {
    const { readerId, partnerId, readAt } = payload;
    const event = { readerId, partnerId, readAt };
    this.server.to(userRoom(partnerId)).emit('message:read', event);
    this.server.to(userRoom(readerId)).emit('message:read', event);
    this.server
      .to(userRoom(readerId))
      .emit('message:unread_count', { count: payload.readerUnreadCount });
  }

  // The sender changed a message: both people's apps show the new text, marked edited.
  @OnEvent(DomainEvents.DirectMessageEdited)
  handleDirectMessageEdited(payload: DirectMessageEditedPayload) {
    const { message } = payload;
    this.server
      .to([userRoom(message.senderId), userRoom(message.recipientId)])
      .emit('message:edited', { message });
  }

  // Deleted for everyone by its sender: both apps drop it, as when staff erase one.
  @OnEvent(DomainEvents.DirectMessageDeleted)
  handleDirectMessageDeleted(payload: DirectMessageDeletedPayload) {
    const { messageId, senderId, recipientId } = payload;
    this.server
      .to([userRoom(senderId), userRoom(recipientId)])
      .emit('message:deleted', { messageId, senderId, recipientId });
    this.server
      .to(userRoom(recipientId))
      .emit('message:unread_count', { count: payload.recipientUnreadCount });
  }

  // Cleared from one person's own view: only their own devices hear, the other person sees nothing change.
  @OnEvent(DomainEvents.DirectMessagesHidden)
  handleDirectMessagesHidden(payload: DirectMessagesHiddenPayload) {
    const { userId, partnerId, messageId } = payload;
    this.server.to(userRoom(userId)).emit('message:hidden', { partnerId, messageId });
    this.server.to(userRoom(userId)).emit('message:unread_count', { count: payload.unreadCount });
  }

  // Staff erased a reported message: both apps drop it, and the recipient's badge is recounted.
  @OnEvent(DomainEvents.DirectMessageErased)
  handleDirectMessageErased(payload: DirectMessageErasedPayload) {
    const { messageId, senderId, recipientId } = payload;
    this.server
      .to([userRoom(senderId), userRoom(recipientId)])
      .emit('message:deleted', { messageId, senderId, recipientId });
    this.server
      .to(userRoom(recipientId))
      .emit('message:unread_count', { count: payload.recipientUnreadCount });
  }

  @OnEvent(DomainEvents.AccountDeleted)
  handleAccountDeleted(payload: AccountDeletedPayload) {
    this.server.in(userRoom(payload.userId)).disconnectSockets(true);
  }

  private async authenticate(socket: AuthedSocket): Promise<void> {
    // The share page's player without an account: one live's public updates, nothing else.
    const watchTicket: unknown = socket.handshake.auth?.watchTicket;
    if (typeof watchTicket === 'string') {
      const { viewerId, streamId } = await this.watchTickets.verify(watchTicket);
      socket.data.userId = viewerId;
      socket.data.watchOnly = { streamId };
      return;
    }
    const claims = await this.jwtService.verifyAsync<AccessTokenClaims>(extractToken(socket), {
      secret: this.config.get<string>('JWT_ACCESS_SECRET'),
    });
    // The access token outlives a logout or a suspension; the session doesn't.
    if (!claims.sid || !(await this.auth.isSessionActive(claims.sid, claims.sub))) {
      throw new Error('Session ended');
    }
    socket.data.userId = claims.sub;
    socket.data.sessionId = claims.sid;
  }

  private async announceHostAway(streamId: string, away: boolean): Promise<void> {
    if (await this.presence.setHostAway(streamId, away)) {
      this.server.to(streamRoom(streamId)).emit('stream:host_status', { streamId, away });
    }
  }

  private async announcePaused(streamId: string, paused: boolean): Promise<void> {
    if (await this.presence.setPaused(streamId, paused)) {
      this.server.to(streamRoom(streamId)).emit('stream:paused', { streamId, paused });
    }
  }

  // A socket whose live ended stops being its host, so later requests answer NOT_HOST.
  private async isStillLive(socket: AuthedSocket, streamId: string): Promise<boolean> {
    if (await this.streams.findLive(streamId)) return true;
    socket.data.hostingStreamId = undefined;
    return false;
  }

  // Online: one of their devices has the app open in front.
  private async isOnline(userId: string): Promise<boolean> {
    const sockets = await this.server.in(userRoom(userId)).fetchSockets();
    return sockets.some((socket) => !(socket.data as SocketData).away);
  }

  // Tells whoever has their conversation open when someone comes or goes;
  // going keeps the time as when they were last seen. Never throws.
  private async refreshPresence(userId: string): Promise<void> {
    try {
      const online = await this.isOnline(userId);
      if (online === this.onlineNow.has(userId)) return;
      if (online) this.onlineNow.add(userId);
      else this.onlineNow.delete(userId);
      const lastSeenAt = await this.activityStatus.markSeen(userId);
      this.server.to(presenceRoom(userId)).emit('presence:changed', {
        userId,
        hidden: false,
        online,
        lastSeenAt: lastSeenAt.toISOString(),
      });
    } catch (error) {
      this.logger.warn(`Could not update ${userId}'s online status: ${error}`);
    }
  }

  private async leaveViewing(socket: AuthedSocket): Promise<void> {
    const streamId = socket.data.viewingStreamId;
    if (!streamId) return;
    socket.data.viewingStreamId = undefined;
    // A host socket that also joined its own live as a viewer stays in the room.
    if (socket.data.hostingStreamId !== streamId) await socket.leave(streamRoom(streamId));
    // Staff watching unseen were never counted.
    if (socket.data.hiddenIn === streamId) {
      socket.data.hiddenIn = undefined;
      return;
    }
    await this.presence.removeViewer(streamId, socket.id);
    this.viewerCounts.schedule(streamId);
  }

  private async isStaffWatcher(socket: AuthedSocket): Promise<boolean> {
    socket.data.staffWatcher ??= await this.streams.isStaffWatcher(socket.data.userId);
    return socket.data.staffWatcher;
  }

  private async roomState(
    live: {
      id: string;
      layout: StreamLayout;
      boardText: string | null;
      boardX: number;
      boardY: number;
      recordingAllowed: boolean;
    } & ShowcaseColumns,
  ): Promise<RoomState> {
    const streamId = live.id;
    const [viewerCount, hostAway, paused, likeCount, moderatorIds, showcase] = await Promise.all([
      this.presence.viewerCount(streamId),
      this.presence.isHostAway(streamId),
      this.presence.isPaused(streamId),
      this.presence.likeCount(streamId),
      this.moderators.listActiveUserIds(streamId),
      // Shopping is extra: a failure here never keeps anyone out of the live.
      this.showcase.stateFor(live).catch((error) => {
        this.logger.warn(`Showcase of ${streamId} unavailable: ${error}`);
        return { showcase: null, shownCount: 0 };
      }),
    ]);
    return {
      viewerCount,
      layout: live.layout,
      hostAway,
      paused,
      likeCount,
      moderatorIds,
      board: boardOf(live),
      showcase: showcase.showcase,
      shownCount: showcase.shownCount,
      recordingAllowed: live.recordingAllowed,
    };
  }

  private async announceModerators(streamId: string): Promise<void> {
    try {
      const moderatorIds = await this.moderators.listActiveUserIds(streamId);
      this.server.to(streamRoom(streamId)).emit('stream:moderators', { streamId, moderatorIds });
    } catch (error) {
      this.logger.warn(`Could not announce the moderators of ${streamId}: ${error}`);
    }
  }

  // Once per person per window (claimArrivalNotice); a burst waits for the throttle.
  private async announceArrival(streamId: string, userId: string): Promise<void> {
    try {
      if (!(await this.presence.claimArrivalNotice(streamId, userId))) return;
    } catch (error) {
      this.logger.warn(`Could not note an arrival in ${streamId}: ${error}`);
      return;
    }
    const pending = this.pendingArrivals.get(streamId);
    this.pendingArrivals.set(streamId, { userId, others: pending ? pending.others + 1 : 0 });
    this.arrivals.schedule(streamId);
  }

  private flushArrivals(streamId: string): void {
    const pending = this.pendingArrivals.get(streamId);
    if (!pending) return;
    this.pendingArrivals.delete(streamId);
    Promise.all([
      this.streams.participantSummaries([pending.userId]),
      this.blockedRoomsOf(pending.userId),
    ]).then(
      ([[user], hidden]) => {
        if (!user) return;
        const room = this.server.to(streamRoom(streamId));
        (hidden.length > 0 ? room.except(hidden) : room).emit('viewer:joined', {
          streamId,
          user,
          others: pending.others,
        });
      },
      (error) => this.logger.warn(`Could not announce an arrival in ${streamId}: ${error}`),
    );
  }

  // The personal rooms of everyone blocked either way with [userId] (plan §6.4).
  private async blockedRoomsOf(userId: string): Promise<string[]> {
    return (await this.social.blockedEitherWayUserIds(userId)).map(userRoom);
  }

  private flushViewerCount(streamId: string): void {
    this.presence.viewerCount(streamId).then(
      (count) =>
        this.server.to(streamRoom(streamId)).emit('viewer_count_update', { streamId, count }),
      (error) => this.logger.warn(`Could not read the viewer count of ${streamId}: ${error}`),
    );
  }

  private flushLikes(streamId: string): void {
    this.presence.likeCount(streamId).then(
      (total) => this.server.to(streamRoom(streamId)).emit('likes_update', { streamId, total }),
      (error) => this.logger.warn(`Could not read the likes of ${streamId}: ${error}`),
    );
  }

  // The host of the live, or someone who may arrange its stage - looked up once a while per socket.
  private async mayArrange(socket: AuthedSocket, streamId: string): Promise<boolean> {
    if (socket.data.hostingStreamId === streamId) return true;
    const trusted = socket.data.arranging;
    if (trusted?.streamId === streamId && trusted.until > Date.now()) return true;
    if (!(await this.streams.canArrangeStage(streamId, socket.data.userId))) return false;
    socket.data.arranging = { streamId, until: Date.now() + ARRANGE_CHECK_TTL_MS };
    return true;
  }

  private flushGuestMove(key: string): void {
    const move = this.pendingMoves.get(key);
    if (!move) return;
    this.pendingMoves.delete(key);
    const { streamId, userId, placement, fromSocketId } = move;
    // Volatile: a slow connection skips a position rather than falling behind on all of them.
    this.server
      .to(streamRoom(streamId))
      .except(fromSocketId)
      .volatile.emit('guest:moving', { streamId, userId, placement });
  }
}

const streamRoom = (streamId: string) => `stream:${streamId}`;
const userRoom = (userId: string) => `user:${userId}`;
const sessionRoom = (sessionId: string) => `session:${sessionId}`;
const PRESENCE_ROOM_PREFIX = 'presence:';
// Everyone whose open conversation is with [userId] - told when they come and go.
const presenceRoom = (userId: string) => `${PRESENCE_ROOM_PREFIX}${userId}`;
const moveKey = (streamId: string, userId: string) => `${streamId}:${userId}`;
const fail = (error: RealtimeError, retryAfterMs?: number): Failure =>
  retryAfterMs ? { ok: false, error, retryAfterMs } : { ok: false, error };

async function parse<T extends object>(dto: ClassConstructor<T>, body: unknown): Promise<T | null> {
  if (typeof body !== 'object' || body === null) return null;
  const request = plainToInstance(dto, body);
  return (await validate(request)).length === 0 ? request : null;
}

function extractToken(socket: Socket): string {
  const authToken = socket.handshake.auth?.token as string | undefined;
  const headerToken = socket.handshake.headers.authorization?.replace('Bearer ', '');
  const token = authToken ?? headerToken;
  if (!token) {
    throw new Error('Missing token');
  }
  return token;
}
