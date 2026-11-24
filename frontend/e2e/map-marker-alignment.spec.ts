import { expect, test, type Page } from '@playwright/test';
import type { Map as MapLibreMap } from 'maplibre-gl';

const SOURCE_ID = 'campus-location-markers';
const LAYER_ID = 'campus-location-marker-symbols';
const tile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAAB/klEQVR42u3TsQ0AMAjAsNL/z0WwMnMD9gmREtn14KovAQYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABsAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMABsA4syBOFr9q4jAAAAAElFTkSuQmCC', 'base64');

declare global {
  interface Window {
    __momentCampusMap?: MapLibreMap;
  }
}

async function openMap(page: Page, school: string) {
  await page.goto('/map?school=' + school);
  await page.waitForFunction((sourceId) => {
    const map = window.__momentCampusMap;
    return map?.getSource(sourceId) && map.querySourceFeatures(sourceId).length > 0;
  }, SOURCE_ID);
}

test.describe('MapLibre location marker alignment', () => {
  test.beforeEach(async ({ page }) => {
    // Keep WebGL projection tests independent of external tile availability.
    await page.route(/^https:\/\/webrd\d+\.is\.autonavi\.com\//, (route) =>
      route.fulfill({ contentType: 'image/png', body: tile }),
    );
  });

  test('categorized locations use the same native canvas as AMap tiles', async ({ page }) => {
    await openMap(page, 'jiangnan');
    const result = await page.evaluate(({ sourceId, layerId }) => {
      const map = window.__momentCampusMap!;
      const features = map.querySourceFeatures(sourceId);
      return {
        canvasCount: document.querySelectorAll('.maplibregl-canvas').length,
        hasBaseTiles: Boolean(map.getSource('amap')),
        domMarkers: document.querySelectorAll('.maplibregl-marker').length,
        allHaveLabels: features.every(({ properties }) =>
          typeof properties.name === 'string' && typeof properties.locationCategory === 'string' && map.hasImage(properties.imageId)),
        anchor: map.getLayoutProperty(layerId, 'icon-anchor'),
      };
    }, { sourceId: SOURCE_ID, layerId: LAYER_ID });

    expect(result).toEqual({ canvasCount: 1, hasBaseTiles: true, domMarkers: 0, allHaveLabels: true, anchor: 'center' });
  });

  test('category filtering updates the native source and restores all locations', async ({ page }) => {
    await openMap(page, 'jiangnan');
    const readCategories = () => page.evaluate((source) => {
      const map = window.__momentCampusMap!;
      return [...new Set(map.querySourceFeatures(source).map((marker) => marker.properties.locationCategory))];
    }, SOURCE_ID);
    await expect.poll(async () => (await readCategories()).length).toBeGreaterThan(1);
    await page.getByRole('button', { name: '餐饮', exact: true }).click();
    await expect.poll(readCategories).toEqual(['dining']);
    await page.getByRole('button', { name: '全部', exact: true }).click();
    await expect.poll(async () => (await readCategories()).length).toBeGreaterThan(1);
  });

  test('the three seeded canteens remain visible and queryable at their geographic anchors across zooms', async ({ page }) => {
    const schools = [
      { code: 'jiangnan', name: '江南大学', location: '第二食堂', coordinates: [120.275560, 31.479920] },
      { code: 'fudan', name: '复旦大学', location: '本部食堂', coordinates: [121.503900, 31.298650] },
      { code: 'zju', name: '浙江大学', location: '西区食堂', coordinates: [120.076500, 30.306500] },
    ] as const;

    for (const school of schools) {
      await openMap(page, school.code);
      await expect(page.getByRole('button', { name: new RegExp(`当前学校：${school.name}`) })).toBeVisible();
      for (const zoom of [14, 16, 18]) {
        await page.evaluate(({ zoom, coordinates }) => {
          window.__momentCampusMap!.jumpTo({ zoom, center: [coordinates[0], coordinates[1]] });
        }, { zoom, coordinates: school.coordinates });
        await expect.poll(() => page.evaluate(({ name, coordinates, layerId }) => {
          const map = window.__momentCampusMap!;
          const point = map.project([coordinates[0], coordinates[1]]);
          return map.queryRenderedFeatures(point, { layers: [layerId] }).some((feature) => feature.properties.name === name);
        }, { name: school.location, coordinates: school.coordinates, layerId: LAYER_ID }),
        { message: `${school.code} at zoom ${zoom}` }).toBe(true);
      }
    }
  });

  test('the location list is usable when WebGL cannot start', async ({ page }) => {
    await page.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        value: function (this: HTMLCanvasElement, id: string, ...args: unknown[]) {
          return id.includes('webgl') ? null : Reflect.apply(getContext, this, [id, ...args]);
        },
      });
    });
    await page.goto('/map?school=jiangnan');
    await expect(page.getByText('地图暂不可用，已切换为列表视图')).toBeVisible();
    await page.getByRole('button', { name: /第二食堂/ }).click();
    await expect(page.getByRole('complementary', { name: '地点详情：第二食堂' })).toBeVisible();
  });

  test('clicking the projected location opens the preview and its independent detail', async ({ page }) => {
    await openMap(page, 'jiangnan');
    await page.evaluate(() => window.__momentCampusMap!.jumpTo({ center: [120.275560, 31.479920], zoom: 16 }));
    await page.waitForFunction((source) => window.__momentCampusMap?.querySourceFeatures(source)
      .some((item) => item.properties.name === '第二食堂'), SOURCE_ID);
    const location = await page.evaluate(({ sourceId, name }) => {
      const map = window.__momentCampusMap!;
      const feature = map.querySourceFeatures(sourceId).find((item) => item.properties.name === name);
      if (!feature || feature.geometry.type !== 'Point') throw new Error('Seeded location is missing');
      const [longitude, latitude] = feature.geometry.coordinates;
      map.jumpTo({ zoom: 16, center: [longitude, latitude] });
      const point = map.project([longitude, latitude]);
      const rect = map.getCanvas().getBoundingClientRect();
      return { x: rect.x + point.x, y: rect.y + point.y, id: feature.properties.locationId as number };
    }, { sourceId: SOURCE_ID, name: '第二食堂' });

    await page.mouse.click(location.x, location.y);
    await expect(page.getByRole('complementary', { name: '地点详情：第二食堂' })).toBeVisible();
    await page.getByRole('button', { name: '查看完整详情' }).click();
    await expect(page).toHaveURL(new RegExp(`/locations/${location.id}\\b`));
    await expect(page.getByRole('heading', { name: '第二食堂' })).toBeVisible();
  });
});
