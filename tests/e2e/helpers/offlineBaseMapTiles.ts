import type { Page } from '@playwright/test';

const transparentTile = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64',
);

/** Built-in basemaps use a transparent local tile; all other HTTP(S) traffic is blocked in these specs. */
export async function routeOfflineBaseMapTiles(page: Page): Promise<void> {
  const builtInTileHosts = new Set([
    'tile.openstreetmap.org',
    'cyberjapandata.gsi.go.jp',
    'maps.gsi.go.jp',
    't.tilemap.jp',
    'basemaps.cartocdn.com',
    'ktgis.net',
    'aginfo.cgk.affrc.go.jp',
    'boiledorange73.sakura.ne.jp',
  ]);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      await route.continue();
      return;
    }
    if ([...builtInTileHosts].some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))) {
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: transparentTile,
      });
      return;
    }
    await route.abort();
  });
}
