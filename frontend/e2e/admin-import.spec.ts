import { expect, test } from '@playwright/test';

test('开通向导保留跨行记录与源行号，坏文件清除旧预览', async ({ page }) => {
  const school = { id: 2, code: 'pku', name: '北京大学', is_active: true };
  await page.setViewportSize({ width: 320, height: 820 });
  await page.addInitScript(({ school }) => {
    localStorage.setItem('auth-storage', JSON.stringify({
      state: {
        isAuthenticated: true,
        accessToken: 'admin-import-test-token',
        user: { id: 1, nickname: '测试管理员', role: 'super_admin', school_id: school.id },
      },
      version: 0,
    }));
  }, { school });

  await page.route('**/api/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/schools') return route.fulfill({ json: [school] });
    if (path === '/api/v1/platform/schools') return route.fulfill({ json: { items: [school], total: 1 } });
    if (path === '/api/v1/platform/schools/2/import') return route.fulfill({
      json: {
        mode: 'preview',
        result: {
          valid: false, total_rows: 2, locations_count: 2, posts_count: 0, locations: [], posts: [],
          errors: [{ row_index: 2, field: 'latitude', message: 'latitude 不能为空' }],
        },
      },
    });
    return route.fulfill({ json: [] });
  });

  await page.goto('/admin/import?school_id=2');
  const upload = page.getByLabel('选择文件');
  const preview = page.getByRole('button', { name: '预览', exact: true });
  await expect(page.getByLabel('目标学校')).toHaveValue('2');
  await upload.setInputFiles({
    name: 'valid-format.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('type,name,description,latitude,longitude\r\n'
      + 'location,样本,"第一行，含""引号""\r\n第二行",39.99,116.31\r\n'
      + 'location,缺坐标,待补充,,'),
  });
  const request = page.waitForRequest('**/api/v1/platform/schools/2/import?dry_run=true');
  await preview.click();
  expect((await request).postDataJSON().rows).toEqual([
    { type: 'location', name: '样本', description: '第一行，含"引号"\n第二行', latitude: 39.99, longitude: 116.31 },
    { type: 'location', name: '缺坐标', description: '待补充', latitude: null, longitude: null },
  ]);
  await expect(page.getByText('第 4 行', { exact: true })).toBeVisible();
  const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, available: document.body.clientWidth }));
  expect(widths.page).toBeLessThanOrEqual(widths.available);

  await upload.setInputFiles({
    name: 'malformed.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('type,name,description\nlocation,样本,"缺少结束引号'),
  });
  await expect(preview).toBeDisabled();
  await expect(page.getByText('第 4 行', { exact: true })).toHaveCount(0);
  await expect(page.getByText('第 2 行开始的记录缺少结束引号')).toBeVisible();
});
