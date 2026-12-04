import { Controller, Get, Query, Req, Res, VERSION_NEUTRAL } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { androidGetAppUrl, appTarget, installLinks } from './share-page';

/**
 * `/get-mela[?open=live/<id>|profile/<id>]` - the early-access steps while
 * Mela was a Google Play closed test. Mela is public now, and links to this
 * page are still out there: it sends a phone straight on (docs/features/
 * share.md). Android (and anything else) goes to Google Play, coming back to
 * what was shared once installed; an iPhone to the App Store once there's a
 * listing, until then to what was shared, in the browser.
 */
@Controller({ path: 'get-mela', version: VERSION_NEUTRAL })
export class GetMelaController {
  constructor(private readonly config: ConfigService) {}

  @Get()
  show(@Query('open') open: unknown, @Req() req: Request, @Res() res: Response): void {
    const target = appTarget(open);
    if (/iPhone|iPad|iPod/i.test(req.get('user-agent') ?? '')) {
      const { iosInstallUrl } = installLinks(this.config);
      res.redirect(
        302,
        iosInstallUrl ?? (target ? `/${target}` : androidGetAppUrl(this.config, target)),
      );
      return;
    }
    res.redirect(302, androidGetAppUrl(this.config, target));
  }
}
