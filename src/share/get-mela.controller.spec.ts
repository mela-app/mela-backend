import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { GetMelaController } from './get-mela.controller';

const LIVE = '3f1c9a52-7c2e-4a8b-9d7e-2b6f0c1d4e5a';
const CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const PLAY = 'https://play.google.com/store/apps/details?id=com.melalive.app';

describe('GetMelaController', () => {
  let settings: Record<string, string>;
  const config = {
    get: (key: string) => settings[key],
    getOrThrow: (key: string) => {
      if (!settings[key]) throw new Error(`${key} is not set`);
      return settings[key];
    },
  };
  const redirect = jest.fn();
  const res = { redirect } as unknown as Response;
  const req = (agent: string) =>
    ({
      get: (name: string) => ({ 'user-agent': agent })[name.toLowerCase()],
    }) as unknown as Request;
  const controller = new GetMelaController(config as unknown as ConfigService);

  beforeEach(() => {
    jest.clearAllMocks();
    settings = { APP_URL_SCHEME: 'melalive', ANDROID_APP_PACKAGE_NAME: 'com.melalive.app' };
  });

  it('sends Android straight to Google Play - no tester steps - coming back to the shared live', () => {
    controller.show(`live/${LIVE}`, req(CHROME), res);

    expect(redirect).toHaveBeenCalledWith(
      302,
      `${PLAY}&referrer=${encodeURIComponent(`mela_open=live/${LIVE}`)}`,
    );
  });

  it('with nothing shared, to the Play listing', () => {
    controller.show(undefined, req(CHROME), res);

    expect(redirect).toHaveBeenCalledWith(302, PLAY);
  });

  it('sends an iPhone to what was shared, in the browser, while there is no App Store listing', () => {
    controller.show(`live/${LIVE}`, req(IPHONE), res);

    expect(redirect).toHaveBeenCalledWith(302, `/live/${LIVE}`);
  });

  it('and to the App Store once there is one', () => {
    settings.IOS_INSTALL_URL = 'https://apps.apple.com/app/id123';

    controller.show(`live/${LIVE}`, req(IPHONE), res);

    expect(redirect).toHaveBeenCalledWith(302, 'https://apps.apple.com/app/id123');
  });
});
