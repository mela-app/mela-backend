import { Injectable } from '@nestjs/common';
import {
  AdminPermission,
  HostingAppealState,
  ReportCaseStatus,
  SellerStatus,
  StreamStatus,
  UserStatus,
} from '@prisma/client';
import { LivePresenceService } from '../../common/presence/live-presence.service';
import { activeRestrictionWhere } from '../../hosting-restrictions/hosting-rules';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BUYER_VISIBLE } from '../../products/product-rules';
import { AdminPrincipal } from '../admin.guard';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DailyRow {
  day: string;
  streams: number;
  signups: number;
}

/** The console's home (plan §6.8): what's happening now, and the last two weeks at a glance. */
@Injectable()
export class AdminOverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly presence: LivePresenceService,
  ) {}

  /** Totals for every staff member; which lives they are only for those who may see them. */
  async overview(admin: AdminPrincipal) {
    const since = new Date(Date.now() - DAY_MS);
    const lives = await this.prisma.stream.findMany({
      where: { status: StreamStatus.LIVE },
      orderBy: { startedAt: 'desc' },
      take: 200,
      select: {
        id: true,
        title: true,
        category: true,
        startedAt: true,
        host: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      },
    });
    const [
      viewerCounts,
      users,
      newUsers,
      suspendedUsers,
      messages,
      streamsStarted,
      alertsSent,
      openReports,
      urgentReports,
      hostingAppeals,
      pendingSellers,
      closeRequests,
      sellers,
      products,
      newProducts,
      contacts,
      wants,
      daily,
    ] = await Promise.all([
      this.presence
        .viewerCounts(lives.map((live) => live.id))
        .catch(() => new Map<string, number>()),
      this.prisma.user.count(),
      this.prisma.user.count({ where: { createdAt: { gte: since } } }),
      this.prisma.user.count({ where: { status: UserStatus.SUSPENDED } }),
      this.prisma.chatMessage.count({ where: { createdAt: { gte: since } } }),
      this.prisma.stream.count({ where: { startedAt: { gte: since } } }),
      this.prisma.adminAlert.count({ where: { createdAt: { gte: since } } }),
      this.prisma.reportCase.count({ where: { status: ReportCaseStatus.OPEN } }),
      this.prisma.reportCase.count({ where: { status: ReportCaseStatus.OPEN, urgent: true } }),
      // Appeals the team hasn't answered, on restrictions still in force.
      this.prisma.hostingRestriction.count({
        where: {
          ...activeRestrictionWhere(new Date()),
          appealState: HostingAppealState.WAITING_STAFF,
        },
      }),
      // Seller applications waiting for a decision (docs/features/shop.md).
      this.prisma.sellerProfile.count({ where: { status: SellerStatus.PENDING } }),
      // Sellers who asked to stop selling, waiting for an answer.
      this.prisma.sellerProfile.count({ where: { closeRequestedAt: { not: null } } }),
      // Selling now, and what buyers can see in shops; products added in the last day.
      this.prisma.sellerProfile.count({ where: { status: SellerStatus.APPROVED } }),
      this.prisma.product.count({ where: BUYER_VISIBLE }),
      this.prisma.product.count({ where: { createdAt: { gte: since } } }),
      // Buyers' Call/Message taps and "I want this" taps in the last day.
      this.prisma.productContact.count({ where: { createdAt: { gte: since } } }),
      this.prisma.productWant.count({ where: { createdAt: { gte: since } } }),
      this.dailySeries(),
    ]);

    const liveNow = lives
      .map((live) => ({ ...live, viewerCount: viewerCounts.get(live.id) ?? 0 }))
      .sort((a, b) => b.viewerCount - a.viewerCount);
    return {
      generatedAt: new Date(),
      live: {
        streams: lives.length,
        viewers: liveNow.reduce((sum, live) => sum + live.viewerCount, 0),
        top: admin.permissions.includes(AdminPermission.VIEW_LIVES) ? liveNow.slice(0, 5) : [],
      },
      users: { total: users, new24h: newUsers, suspended: suspendedUsers },
      activity24h: { messages, streamsStarted, alertsSent },
      // Only for staff who may see reports.
      reports: admin.permissions.includes(AdminPermission.VIEW_REPORTS)
        ? { open: openReports, urgent: urgentReports }
        : null,
      // Only for staff who may see hosting restrictions.
      hosting: admin.permissions.includes(AdminPermission.VIEW_HOSTING_RESTRICTIONS)
        ? { waitingAppeals: hostingAppeals }
        : null,
      // Only for staff who may see the shop.
      shop: admin.permissions.includes(AdminPermission.VIEW_SHOP)
        ? {
            pendingSellers,
            closeRequests,
            sellers,
            products,
            newProducts24h: newProducts,
            contacts24h: contacts,
            wants24h: wants,
          }
        : null,
      daily,
    };
  }

  // The last 14 whole UTC days, oldest first, zero-filled, so the chart never has gaps.
  private async dailySeries(): Promise<DailyRow[]> {
    const rows = await this.prisma.$queryRaw<DailyRow[]>`
      SELECT to_char(d, 'YYYY-MM-DD') AS day,
        (SELECT count(*)::int FROM streams s WHERE s."startedAt" >= d AND s."startedAt" < d + interval '1 day') AS streams,
        (SELECT count(*)::int FROM users u WHERE u."createdAt" >= d AND u."createdAt" < d + interval '1 day') AS signups
      FROM generate_series(
        date_trunc('day', now() AT TIME ZONE 'UTC') - interval '13 days',
        date_trunc('day', now() AT TIME ZONE 'UTC'),
        interval '1 day'
      ) AS d
      ORDER BY d`;
    return rows;
  }
}
