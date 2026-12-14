import { AuditCategory } from '@prisma/client';

/**
 * Every action the audit trail records, grouped for filtering. Adding one
 * here (and recording it) needs no migration - `action` is plain text.
 */
export const AUDIT_ACTIONS = {
  'auth.signed_up': { category: 'AUTH', label: 'Created an account' },
  'auth.signed_in': { category: 'AUTH', label: 'Signed in to the app' },
  'auth.signed_out': { category: 'AUTH', label: 'Signed out of the app' },
  'auth.devices_removed': { category: 'AUTH', label: 'Signed out some of their own devices' },
  'admin.signed_in': { category: 'AUTH', label: 'Signed in to the admin console' },
  'admin.sign_in_failed': { category: 'AUTH', label: 'Failed admin console sign-in' },
  'admin.signed_out': { category: 'AUTH', label: 'Signed out of the admin console' },
  'admin.session_revoked': { category: 'AUTH', label: 'Signed out one of their console devices' },

  'account.profile_updated': { category: 'ACCOUNT', label: 'Updated their profile' },
  'account.password_changed': { category: 'ACCOUNT', label: 'Changed their password' },
  'account.password_added': { category: 'ACCOUNT', label: 'Added a password' },
  'account.email_changed': { category: 'ACCOUNT', label: 'Changed their email' },
  'account.identity_linked': { category: 'ACCOUNT', label: 'Linked a sign-in method' },
  'account.deleted': { category: 'ACCOUNT', label: 'Deleted their account' },
  'account.notification_settings_changed': {
    category: 'ACCOUNT',
    label: 'Changed their notification settings',
  },
  'account.terms_accepted': { category: 'ACCOUNT', label: 'Accepted the Terms and Privacy Policy' },

  'user.suspended': { category: 'ADMIN', label: 'Suspended an account' },
  'user.reinstated': { category: 'ADMIN', label: 'Reinstated an account' },
  'user.role_changed': { category: 'ADMIN', label: 'Changed a platform role' },
  'user.permissions_changed': { category: 'ADMIN', label: "Changed a moderator's access" },
  'user.profile_edited': { category: 'ADMIN', label: "Edited a user's profile" },
  'user.sessions_revoked': { category: 'ADMIN', label: 'Signed a user out everywhere' },
  'user.note_added': { category: 'ADMIN', label: 'Added a note to an account' },
  'user.note_deleted': { category: 'ADMIN', label: 'Removed a note from an account' },
  'campaign.scheduled': { category: 'ADMIN', label: 'Sent or scheduled a push campaign' },
  'campaign.cancelled': { category: 'ADMIN', label: 'Cancelled a push campaign' },
  'campaign.deleted': { category: 'ADMIN', label: 'Deleted a push campaign' },
  'announcement.published': { category: 'ADMIN', label: 'Published an in-app banner' },
  'announcement.updated': { category: 'ADMIN', label: 'Changed an in-app banner' },
  'announcement.ended': { category: 'ADMIN', label: 'Ended an in-app banner' },
  'announcement.deleted': { category: 'ADMIN', label: 'Deleted an in-app banner' },
  'featured_host.added': { category: 'ADMIN', label: 'Featured a host' },
  'featured_host.removed': { category: 'ADMIN', label: 'Stopped featuring a host' },
  'featured_host.reordered': { category: 'ADMIN', label: 'Reordered featured hosts' },
  'user.deleted': { category: 'ADMIN', label: 'Deleted an account' },
  'admin.staff_created': { category: 'ADMIN', label: 'Created a staff account' },
  'admin.seeded': { category: 'ADMIN', label: 'Created the default super admin' },
  'admin.audit_exported': { category: 'ADMIN', label: 'Exported the audit log' },
  'admin.private_messages_viewed': { category: 'ADMIN', label: 'Read private messages' },
  'crash.deleted': { category: 'ADMIN', label: 'Removed an app crash and its reports' },
  'crash.report_deleted': { category: 'ADMIN', label: 'Removed an app crash report' },
  'crash.exported': { category: 'ADMIN', label: 'Exported app crash reports' },
  'live_health.exported': { category: 'ADMIN', label: 'Exported live connection health' },
  'data.cleared': { category: 'ADMIN', label: 'Removed stored data' },
  'data.reset': { category: 'ADMIN', label: 'Reset all data' },

  // Live shopping (docs/features/shop.md).
  'seller.applied': { category: 'SHOP', label: 'Applied to sell' },
  'seller.updated': { category: 'SHOP', label: "Changed their shop's details" },
  'seller.approved': { category: 'SHOP', label: 'Approved a seller' },
  'seller.rejected': { category: 'SHOP', label: 'Rejected a seller application' },
  'seller.paused': { category: 'SHOP', label: "Paused someone's selling" },
  'seller.resumed': { category: 'SHOP', label: "Gave someone's selling back" },
  'seller.revoked': { category: 'SHOP', label: 'Revoked a seller' },
  'seller.close_requested': { category: 'SHOP', label: 'Asked to stop selling' },
  'seller.close_withdrawn': { category: 'SHOP', label: 'Took back their request to stop selling' },
  'seller.closed': { category: 'SHOP', label: "Closed a shop at the seller's request" },
  'seller.close_declined': {
    category: 'SHOP',
    label: 'Kept a shop open after the seller asked to close',
  },
  'seller.limit_changed': { category: 'SHOP', label: "Changed a seller's product limit" },
  'product.created': { category: 'SHOP', label: 'Added a product' },
  'product.updated': { category: 'SHOP', label: 'Changed a product' },
  'product.deleted': { category: 'SHOP', label: 'Deleted a product' },
  'product.sold_out': { category: 'SHOP', label: 'Marked a product sold out' },
  'product.back_in_stock': { category: 'SHOP', label: 'Marked a product back in stock' },
  'product.hidden': { category: 'SHOP', label: 'Hid a product' },
  'product.unhidden': { category: 'SHOP', label: 'Showed a hidden product again' },
  'product.removed': { category: 'SHOP', label: 'Removed a product' },
  'product.shown': { category: 'SHOP', label: 'Showed a product in a live' },
  'product.unshown': { category: 'SHOP', label: 'Took a product off a live' },
  'product.wanted': { category: 'SHOP', label: 'Wanted a product in a live' },
  'product.contacted': { category: 'SHOP', label: 'Contacted a seller about a product' },

  'stream.started': { category: 'STREAM', label: 'Went live' },
  'stream.ended': { category: 'STREAM', label: 'Live ended' },
  'stream.layout_changed': { category: 'STREAM', label: 'Changed the live layout' },
  'stream.recording_changed': { category: 'STREAM', label: 'Changed who can record the live' },
  'stream.shared': { category: 'STREAM', label: 'Invited friends to a live' },
  'stream.locked': { category: 'STREAM', label: 'Locked a live' },
  'stream.unlocked': { category: 'STREAM', label: 'Unlocked a live' },
  'stream.joined': { category: 'STREAM', label: 'Joined a live' },
  'stream.watched_as_staff': { category: 'STREAM', label: 'Watched a live unseen, as staff' },
  'stream.board_changed': { category: 'STREAM', label: 'Changed the text on a live' },
  'stream.scheduled': { category: 'STREAM', label: 'Scheduled a live' },
  'stream.schedule_cancelled': { category: 'STREAM', label: 'Cancelled a scheduled live' },
  'stream.reminder_set': { category: 'STREAM', label: 'Asked to be reminded of a live' },
  'stream.reminder_removed': { category: 'STREAM', label: 'Stopped a live reminder' },

  'chat.message_deleted': { category: 'CHAT', label: 'Deleted a chat message' },
  'chat.message_pinned': { category: 'CHAT', label: 'Pinned a chat message' },
  'chat.message_unpinned': { category: 'CHAT', label: 'Unpinned a chat message' },
  'message.sent': { category: 'CHAT', label: 'Sent a private message' },
  'message.edited': { category: 'CHAT', label: 'Edited a private message' },
  'message.deleted': { category: 'CHAT', label: 'Deleted a private message for everyone' },
  'message.hidden': { category: 'CHAT', label: 'Deleted private messages for themselves' },

  'moderation.user_banned': { category: 'MODERATION', label: 'Banned someone from a live' },
  'moderation.ban_lifted': { category: 'MODERATION', label: 'Lifted a live ban' },
  'moderation.chat_muted': { category: 'MODERATION', label: 'Muted someone in chat' },
  'moderation.chat_unmuted': { category: 'MODERATION', label: 'Unmuted someone in chat' },
  'moderation.moderator_added': { category: 'MODERATION', label: 'Added a moderator' },
  'moderation.moderator_updated': {
    category: 'MODERATION',
    label: "Changed a moderator's abilities",
  },
  'moderation.moderator_removed': { category: 'MODERATION', label: 'Removed a moderator' },
  'moderation.guest_mic_locked': { category: 'MODERATION', label: "Turned off a guest's mic" },
  'moderation.guest_mic_unlocked': { category: 'MODERATION', label: "Allowed a guest's mic again" },
  'moderation.recording_allowed': {
    category: 'MODERATION',
    label: 'Allowed someone to record a live',
  },
  'moderation.recording_revoked': {
    category: 'MODERATION',
    label: 'Stopped someone recording a live',
  },
  'report.submitted': { category: 'MODERATION', label: 'Reported something' },
  'report.actioned': { category: 'MODERATION', label: 'Acted on a report' },
  'report.dismissed': { category: 'MODERATION', label: 'Dismissed a report' },
  'report.private_message_removed': {
    category: 'MODERATION',
    label: 'Removed a reported private message',
  },
  'hosting.restricted': { category: 'MODERATION', label: "Paused someone's hosting" },
  'hosting.lifted': { category: 'MODERATION', label: "Gave someone's hosting back" },
  'hosting.changed': { category: 'MODERATION', label: 'Changed a hosting restriction' },
  'hosting.appeal_sent': { category: 'MODERATION', label: 'Appealed a hosting restriction' },
  'hosting.appeal_kept': {
    category: 'MODERATION',
    label: 'Kept a hosting restriction after an appeal',
  },
  'hosting.appeal_asked': {
    category: 'MODERATION',
    label: 'Asked a host for more about their appeal',
  },
  'hosting_reason.created': { category: 'SETTINGS', label: 'Added a hosting restriction reason' },
  'hosting_reason.updated': { category: 'SETTINGS', label: 'Changed a hosting restriction reason' },
  'hosting_reason.archived': {
    category: 'SETTINGS',
    label: 'Archived a hosting restriction reason',
  },
  'hosting_reason.restored': {
    category: 'SETTINGS',
    label: 'Restored a hosting restriction reason',
  },

  'guest.requested': { category: 'GUEST', label: 'Asked to join the stage' },
  'guest.invited': { category: 'GUEST', label: 'Invited someone on stage' },
  'guest.joined': { category: 'GUEST', label: 'Joined the stage' },
  'guest.left': { category: 'GUEST', label: 'Left the stage' },
  'guest.removed': { category: 'GUEST', label: 'Removed a guest from the stage' },
  'guest.request_accepted': { category: 'GUEST', label: 'Said yes to someone joining the stage' },
  'guest.request_rejected': { category: 'GUEST', label: 'Said no to someone joining the stage' },
  'guest.request_cancelled': { category: 'GUEST', label: 'Withdrew a stage request or invite' },
  'guest.moved': { category: 'GUEST', label: 'Moved a guest on the stage' },
  'guest.spotlighted': { category: 'GUEST', label: 'Changed who fills the stage' },

  'social.followed': { category: 'SOCIAL', label: 'Followed someone' },
  'social.unfollowed': { category: 'SOCIAL', label: 'Unfollowed someone' },
  'social.blocked': { category: 'SOCIAL', label: 'Blocked someone' },
  'social.unblocked': { category: 'SOCIAL', label: 'Unblocked someone' },
  'social.chat_muted': { category: 'SOCIAL', label: "Hid someone's chat messages" },
  'social.chat_unmuted': { category: 'SOCIAL', label: "Showed someone's chat messages again" },
  'social.live_alerts_changed': { category: 'SOCIAL', label: 'Changed live alerts for someone' },

  'alert.sent': { category: 'ALERT', label: 'Sent an in-app alert' },

  'phrase.added': { category: 'SETTINGS', label: 'Added a banned phrase' },
  'phrase.updated': { category: 'SETTINGS', label: 'Changed a banned phrase' },
  'phrase.removed': { category: 'SETTINGS', label: 'Removed a banned phrase' },

  'app.release_published': { category: 'SETTINGS', label: 'Published an app update' },
  'app.release_updated': { category: 'SETTINGS', label: 'Changed an app update' },
  'app.release_withdrawn': { category: 'SETTINGS', label: 'Withdrew an app update' },

  'video.provider_switched': { category: 'SETTINGS', label: 'Switched where new lives go' },
  'video.settings_changed': { category: 'SETTINGS', label: 'Changed the video settings' },
} as const satisfies Record<string, { category: AuditCategory; label: string }>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export const AUDIT_CATEGORY_LABELS: Record<AuditCategory, string> = {
  SHOP: 'Shop',
  AUTH: 'Sign-in',
  ACCOUNT: 'Account',
  ADMIN: 'User management',
  STREAM: 'Lives',
  CHAT: 'Chat',
  MODERATION: 'Moderation',
  GUEST: 'Guests',
  SOCIAL: 'Social',
  ALERT: 'Alerts',
  SETTINGS: 'Settings',
};

export type AuditTargetType =
  | 'USER'
  | 'STREAM'
  | 'MESSAGE'
  | 'ALERT'
  | 'PHRASE'
  | 'CONVERSATION'
  | 'APP_RELEASE'
  // One of the data sets on the console's Data page.
  | 'DATA'
  // A case on the console's Reports page.
  | 'REPORT'
  // A saved reason for pausing someone's hosting.
  | 'HOSTING_REASON'
  // A push campaign, or an in-app banner (docs/features/campaigns.md).
  | 'CAMPAIGN'
  | 'ANNOUNCEMENT'
  // A live a host announced ahead of time.
  | 'SCHEDULED_LIVE'
  // A product in a seller's shop.
  | 'PRODUCT';

// What entries say instead of a deleted account's name.
export const DELETED_ACCOUNT_LABEL = 'Deleted account';

export function isAuditAction(value: string): value is AuditAction {
  return Object.prototype.hasOwnProperty.call(AUDIT_ACTIONS, value);
}
