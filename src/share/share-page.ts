import { ConfigService } from '@nestjs/config';

/** Where a phone without the app gets it (docs/features/share.md). */
export interface InstallLinks {
  androidPackage: string;
  // ANDROID_INSTALL_URL, or else the Play Store listing of the app's package.
  androidInstallUrl: string;
  // IOS_INSTALL_URL; none until there's an App Store listing.
  iosInstallUrl: string | null;
}

export function installLinks(config: ConfigService): InstallLinks {
  const androidPackage = config.getOrThrow<string>('ANDROID_APP_PACKAGE_NAME');
  return {
    androidPackage,
    androidInstallUrl:
      config.get<string>('ANDROID_INSTALL_URL') ||
      `https://play.google.com/store/apps/details?id=${encodeURIComponent(androidPackage)}`,
    iosInstallUrl: config.get<string>('IOS_INSTALL_URL') || null,
  };
}

export function escapeHtml(value: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };
  return value.replace(/[&<>"']/g, (char) => entities[char]);
}

// Inside a <script>, a `</script>` or `<!--` in a value would end it early.
export function jsonForHtml(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** What a share link opens in the app: `live/<id>` or `profile/<id>`. */
export type AppTarget = `${'live' | 'profile'}/${string}`;

const TARGET = /^(live|profile)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function appTarget(value: unknown): AppTarget | null {
  return typeof value === 'string' && TARGET.test(value) ? (value as AppTarget) : null;
}

/**
 * Where an Android phone without Mela goes: the Play listing, telling the app
 * once installed what was shared ([withInstallReferrer]). Absolute: Chrome only
 * follows an intent's fallback to a full web address.
 */
export function androidGetAppUrl(config: ConfigService, target: AppTarget | null): string {
  return withInstallReferrer(installLinks(config).androidInstallUrl, target);
}

/**
 * A Google Play listing link that tells the app, once installed, what was
 * shared: Play hands `referrer` to the app on its first launch (mobile:
 * install_referrer.dart), which opens [target] after sign-up. Other links
 * are left as they are.
 */
export function withInstallReferrer(url: string, target: AppTarget | null): string {
  if (!target || !/^https:\/\/play\.google\.com\/store\/apps\/details\?/i.test(url)) return url;
  return `${url}&referrer=${encodeURIComponent(`mela_open=${target}`)}`;
}

/**
 * An app's own browser - TikTok's above all, where Mela's links arrive.
 * Opening another app from it, or signing in to Google, doesn't work there:
 * the pages say to open the link in the phone's browser first.
 */
export function inAppBrowser(userAgent: string | undefined): string | null {
  const agent = userAgent ?? '';
  if (/musical_ly|Bytedance|TikTok|trill_/i.test(agent)) return 'TikTok';
  if (/Instagram/i.test(agent)) return 'Instagram';
  if (/FBAN|FBAV|FB_IAB/i.test(agent)) return 'Facebook';
  if (/Snapchat/i.test(agent)) return 'Snapchat';
  if (/Telegram/i.test(agent)) return 'Telegram';
  // Android's WebView inside some other app.
  if (/Android/i.test(agent) && /; wv\)/.test(agent)) return 'this app';
  return null;
}

/** An Android intent that opens [target] in Mela, or goes to [fallbackUrl]. */
export function androidIntent(
  scheme: string,
  androidPackage: string,
  target: AppTarget,
  fallbackUrl: string,
): string {
  return (
    `intent://${target}#Intent;scheme=${scheme};package=${androidPackage};` +
    `S.browser_fallback_url=${encodeURIComponent(fallbackUrl)};end`
  );
}
