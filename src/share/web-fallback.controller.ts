import { liveLabel } from '../streams/live-title';
import { Controller, Get, Param, Req, Res, VERSION_NEUTRAL } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StreamStatus, StreamVisibility } from '@prisma/client';
import { isUUID } from 'class-validator';
import type { Request, Response } from 'express';
import { PrismaService } from '../common/prisma/prisma.service';
import { MELA_COLORS, MELA_LOGO_SVG } from './brand';
import {
  androidGetAppUrl,
  androidIntent,
  appTarget,
  escapeHtml,
  inAppBrowser,
  InstallLinks,
  installLinks,
  jsonForHtml,
  withInstallReferrer,
} from './share-page';

/** Firebase's public web settings: the player's Continue with Google (docs/features/auth.md). */
export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
}

/** What the browser player (the mela-web repository) needs to know about this page. */
export interface PlayerConfig extends InstallLinks {
  streamId: string;
  appScheme: string;
  /** Absent until the Firebase web app is set up: the player then sends people to the app to sign up. */
  firebase?: FirebaseWebConfig;
}

/**
 * The browser-facing side of a share link (plan §6.12): no app installed, a
 * computer, or a crawler generating a chat-app link preview. The preview tags
 * are server-rendered here; while the live is on, the page also loads the
 * browser player (mela-web, served under /web/) over the same markup - which
 * stays as the page if the player can't load. Deliberately unversioned
 * (`VERSION_NEUTRAL`) - `/live/:id` is what goes on `https://{app-domain}/...`,
 * not `/v1/live/:id`. See docs/features/share.md.
 */
@Controller({ path: 'live', version: VERSION_NEUTRAL })
export class WebFallbackController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  @Get(':id')
  async show(@Param('id') id: string, @Res() res: Response, @Req() req?: Request): Promise<void> {
    const stream = isUUID(id)
      ? await this.prisma.stream.findUnique({
          where: { id },
          select: {
            title: true,
            status: true,
            thumbnailUrl: true,
            visibility: true,
            host: { select: { displayName: true } },
          },
        })
      : null;
    // A followers' or friends' live isn't played or described to a browser
    // that can't say who it is: the app checks (docs/features/streams.md).
    const isLive =
      stream?.status === StreamStatus.LIVE && stream.visibility === StreamVisibility.PUBLIC;
    const scheme = this.config.getOrThrow<string>('APP_URL_SCHEME');
    const player = isLive ? this.playerConfig(id, scheme) : null;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (player) res.setHeader('Content-Security-Policy', this.playerCsp(player.firebase));
    // Continue with Google opens Google's sign-in in a popup that reports back
    // to this page. helmet's default (same-origin) cut that line, so the page
    // saw the popup as closed and nobody could sign in with Google on the web.
    if (player?.firebase) res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.send(renderPage(stream, id, scheme, player, this.openLinks(id, scheme, req)));
  }

  // Without Mela, Android lands on Google Play and comes back to this live
  // once installed (docs/features/share.md).
  private openLinks(id: string, scheme: string, req?: Request): OpenLinks {
    const deepLink = `${scheme}://live/${encodeURIComponent(id)}`;
    const target = appTarget(`live/${id}`);
    const agent = req?.get('user-agent') ?? '';
    if (!target) return { open: deepLink, getApp: null };
    const getApp = androidGetAppUrl(this.config, target);
    // Another app's browser can't open apps: straight to the store.
    if (inAppBrowser(agent)) return { open: getApp, getApp: null };
    // A computer or an iPhone can't open the Android app: the page offers the
    // live in this browser, and Mela for an Android phone.
    const device = deviceOf(agent);
    if (agent && device !== 'android') {
      const { androidInstallUrl, iosInstallUrl } = installLinks(this.config);
      return {
        open: device === 'iphone' && iosInstallUrl ? deepLink : null,
        getApp: null,
        device,
        storeUrl:
          device === 'iphone' && iosInstallUrl
            ? iosInstallUrl
            : withInstallReferrer(androidInstallUrl, target),
      };
    }
    // No user agent at all (no browser sends none): the plain app link.
    if (!agent) return { open: deepLink, getApp };
    const { androidPackage } = installLinks(this.config);
    return { open: androidIntent(scheme, androidPackage, target, getApp), getApp };
  }

  private playerConfig(streamId: string, appScheme: string): PlayerConfig {
    const firebase = this.firebaseWebConfig();
    return {
      streamId,
      appScheme,
      ...installLinks(this.config),
      androidInstallUrl: androidGetAppUrl(this.config, appTarget(`live/${streamId}`)),
      ...(firebase && { firebase }),
    };
  }

  private firebaseWebConfig(): FirebaseWebConfig | null {
    const apiKey = this.config.get<string>('FIREBASE_WEB_API_KEY');
    const appId = this.config.get<string>('FIREBASE_WEB_APP_ID');
    const projectId = this.config.get<string>('FIREBASE_PROJECT_ID');
    if (!apiKey || !appId || !projectId) return null;
    const authDomain =
      this.config.get<string>('FIREBASE_AUTH_DOMAIN') || `${projectId}.firebaseapp.com`;
    return { apiKey, authDomain, projectId, appId };
  }

  // Helmet's default would block the video SDKs' connections to their servers. Outside
  // production, plain http:/ws: too: a LiveKit server and photos on a development machine.
  private playerCsp(firebase?: FirebaseWebConfig): string {
    const development = this.config.get<string>('NODE_ENV') !== 'production';
    const directives: [string, string[]][] = [
      ['default-src', ["'self'"]],
      // Google's sign-in popup talks to the page through Firebase's frame and Google's script.
      ['script-src', ["'self'", ...(firebase ? ['https://apis.google.com'] : [])]],
      ['style-src', ["'self'", "'unsafe-inline'"]],
      ['img-src', ["'self'", 'data:', 'blob:', 'https:', ...(development ? ['http:'] : [])]],
      ['media-src', ["'self'", 'blob:', 'mediastream:']],
      ['connect-src', ["'self'", 'https:', 'wss:', ...(development ? ['http:', 'ws:'] : [])]],
      ['worker-src', ["'self'", 'blob:']],
      ['font-src', ["'self'", 'data:']],
      ...(firebase
        ? [['frame-src', [`https://${firebase.authDomain}`]] as [string, string[]]]
        : []),
      ['object-src', ["'none'"]],
      ['base-uri', ["'none'"]],
      ['form-action', ["'self'"]],
      ['frame-ancestors', ["'none'"]],
    ];
    return directives.map(([name, sources]) => `${name} ${sources.join(' ')}`).join('; ');
  }
}

/** Where the page's buttons go on this phone. */
interface OpenLinks {
  // Null where the app can't open (a computer; an iPhone without an App Store listing).
  open: string | null;
  // Android: "New to Mela?" - Google Play, coming back to this live once installed.
  getApp: string | null;
  device?: Device;
  // Computers and iPhones: where to get Mela (the Play listing, or the App Store once there's one).
  storeUrl?: string;
}

type Device = 'android' | 'iphone' | 'computer';

function deviceOf(userAgent: string): Device {
  if (/Android/i.test(userAgent)) return 'android';
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'iphone';
  return 'computer';
}

interface StreamPreview {
  title: string;
  status: StreamStatus;
  visibility?: StreamVisibility;
  // A recent frame of a running live: the link's preview picture.
  thumbnailUrl?: string | null;
  host: { displayName: string };
}

// The buttons under the title: on Android, open the live in Mela; on a
// computer or an iPhone - where this page shows only if the live couldn't
// play here - try again, and get Mela for a phone.
function actions(links: OpenLinks, isLive: boolean): string {
  const getApp = links.getApp
    ? `
<a class="get" href="${escapeHtml(links.getApp)}">New to Mela? Get it on Google Play</a>`
    : '';
  if (!links.device || links.device === 'android') {
    return `<a class="open" href="${escapeHtml(links.open ?? '')}">Open in Mela</a>${getApp}`;
  }
  const retry = isLive
    ? `
<p class="note">The live couldn't load in this browser. Try again, or open this link on your phone.</p>
<a class="open" href="">Try again</a>`
    : '';
  const open = links.open
    ? `
<a class="get" href="${escapeHtml(links.open)}">Open in Mela</a>`
    : '';
  const store = links.storeUrl
    ? `
<a class="get" href="${escapeHtml(links.storeUrl)}">${
        links.device === 'iphone' && links.open ? 'Get Mela' : 'Get Mela for Android'
      }</a>`
    : '';
  return `${retry}${open}${store}`;
}

function renderPage(
  stream: StreamPreview | null,
  id: string,
  scheme: string,
  player: PlayerConfig | null,
  links: OpenLinks = { open: `${scheme}://live/${encodeURIComponent(id)}`, getApp: null },
): string {
  const restricted =
    stream?.status === StreamStatus.LIVE &&
    stream.visibility !== undefined &&
    stream.visibility !== StreamVisibility.PUBLIC;
  const isLive = stream?.status === StreamStatus.LIVE && !restricted;
  const title = restricted
    ? 'A private live'
    : stream
      ? escapeHtml(liveLabel(stream.title, stream.host.displayName))
      : 'This live has ended';
  const description = restricted
    ? `${escapeHtml(stream!.host.displayName)} is live for their ${
        stream!.visibility === StreamVisibility.FRIENDS ? 'friends' : 'followers'
      } - open it in the app to watch.`
    : stream
      ? isLive
        ? `${escapeHtml(stream.host.displayName)} is live now on Mela`
        : `${escapeHtml(stream.host.displayName)}'s live has ended - check out their profile`
      : "This live doesn't exist or has ended.";
  const playerTags = player
    ? `
<link rel="stylesheet" href="/web/player.css" />
<script id="mela-player-config" type="application/json">${jsonForHtml(player)}</script>
<script type="module" src="/web/player.js"></script>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${title} - Mela</title>
<meta name="theme-color" content="#0E0E14" />
<meta property="og:site_name" content="Mela" />
<meta property="og:type" content="video.other" />
<meta property="og:title" content="${title}" />
<meta property="og:description" content="${description}" />
<meta name="description" content="${description}" />${
    isLive && stream?.thumbnailUrl
      ? `
<meta property="og:image" content="${escapeHtml(stream.thumbnailUrl)}" />
<meta name="twitter:card" content="summary_large_image" />`
      : ''
  }
<style>
:root { color-scheme: dark; }
html, body { margin: 0; background: #0e0e14; color: #f5f5f7; font: 16px/1.5 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; }
.fallback { min-height: 100vh; display: grid; place-items: center; }
.fallback main { width: min(100% - 48px, 420px); padding: 48px 0; text-align: center; }
.fallback .logo svg { height: 56px; width: auto; }
.fallback .live { display: inline-block; margin-top: 32px; padding: 2px 10px; border-radius: 999px; background: #ff3b5c; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; }
.fallback h1 { margin: 16px 0 8px; font-size: 24px; line-height: 1.3; overflow-wrap: anywhere; }
.fallback p { margin: 0; color: #9c9cac; }
.fallback .get { display: block; margin-top: 16px; color: #7cc4e8; }
.fallback .note { margin-top: 24px; font-size: 14px; }
.fallback .open { display: block; margin-top: 32px; padding: 14px 20px; border-radius: 999px; background: ${MELA_COLORS.teal}; color: #fff; font-weight: 700; text-decoration: none; }
</style>${playerTags}
</head>
<body>
<div id="mela-player">
<div class="fallback">
<main>
<div class="logo">${MELA_LOGO_SVG}</div>
${isLive || restricted ? '<div class="live">LIVE</div>' : ''}
<h1>${title}</h1>
<p>${description}</p>
${actions(links, isLive)}
</main>
</div>
</div>
</body>
</html>`;
}
