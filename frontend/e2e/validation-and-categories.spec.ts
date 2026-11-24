import { test, expect } from './helpers';

const schools = [
  { id: 1, code: 'jiangnan', name: '江南大学', center_lat: 31.48, center_lng: 120.27, map_zoom: 16 },
  { id: 2, code: 'fudan', name: '复旦大学', center_lat: 31.30, center_lng: 121.50, map_zoom: 16 },
];

const categories = {
  jiangnan: [{ id: 101, name: '江南分类', code: 'stable-code', icon: '甲', sort_order: 1 }],
  fudan: [{ id: 909, name: '复旦分类', code: 'stable-code', icon: '乙', sort_order: 1 }],
};

test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/schools', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(schools) });
  });
  await page.route('**/api/v1/locations', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
});

test('搜索分类加载失败后可重试恢复', async ({ page }) => {
  let attempts = 0;
  let shouldFail = true;
  await page.route('**/api/v1/categories', async (route) => {
    attempts += 1;
    if (shouldFail) {
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"failed"}' });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(categories.jiangnan) });
  });

  await page.goto('/search?school=jiangnan');
  await page.getByRole('button', { name: /^筛选/ }).click();
  await expect(page.getByRole('button', { name: '重试分类' })).toBeVisible();
  await expect(page.getByRole('option', { name: /江南分类/ })).toHaveCount(0);
  const failedAttempts = attempts;
  shouldFail = false;
  await page.getByRole('button', { name: '重试分类' }).click();
  await expect(page.getByRole('option', { name: /江南分类/ })).toHaveCount(1);
  expect(attempts).toBeGreaterThan(failedAttempts);
});

test('地图降级列表可重试加载地点', async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: function (this: HTMLCanvasElement, id: string, ...args: unknown[]) {
        return id.includes('webgl') ? null : Reflect.apply(getContext, this, [id, ...args]);
      },
    });
  });
  let available = false;
  await page.route('**/api/v1/locations', (route) => available
    ? route.fulfill({ json: [{
        id: 1, school_id: 1, name: '江南食堂', avg_score: 0, rating_count: 0, review_count: 0,
        latitude: 31.48, longitude: 120.27, location_category: 'dining', is_verified: true,
      }] })
    : route.fulfill({ status: 500, json: { detail: '地点暂时无法加载' } }),
  );

  await page.goto('/map?school=jiangnan');
  await expect(page.getByText('地点加载失败')).toBeVisible();
  available = true;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByRole('button', { name: /江南食堂/ })).toBeVisible();
  await expect(page.getByText('地点加载失败')).toHaveCount(0);
});

test('搜索切校后清除旧校分类并按新校请求', async ({ page }) => {
  const categoryHeaders: string[] = [];
  await page.route('**/api/v1/categories', async (route) => {
    const schoolCode = await route.request().headerValue('x-school-code') ?? '';
    categoryHeaders.push(schoolCode);
    return route.fulfill({ json: schoolCode === 'fudan' ? categories.fudan : categories.jiangnan });
  });
  await page.goto('/search?school=jiangnan');
  await page.getByRole('button', { name: /^筛选/ }).click();
  const jiangnanOption = page.getByRole('option', { name: /江南分类/ });
  await expect(jiangnanOption).toHaveCount(1);

  await page.getByRole('button', { name: /当前学校：江南大学/ }).click();
  await page.getByRole('option', { name: /复旦大学/ }).click();
  await page.getByRole('button', { name: /^筛选/ }).click();
  await expect(jiangnanOption).toHaveCount(0);
  await expect(page.getByRole('option', { name: /复旦分类/ })).toHaveCount(1);
  expect(categoryHeaders).toContain('jiangnan');
  expect(categoryHeaders).toContain('fudan');
});
