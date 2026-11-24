import { expect, test, type Page } from '@playwright/test';

const jiangnan = { id: 1, code: 'jiangnan', name: '江南大学', center_lat: 31.48, center_lng: 120.27, map_zoom: 16, is_active: true };
const pku = { id: 4, code: 'pku', name: '北京大学', center_lat: 39.99, center_lng: 116.31, map_zoom: 16, is_active: true };
const tju = { id: 5, code: 'tju', name: '天津大学', center_lat: 39.00, center_lng: 117.31, map_zoom: 15, is_active: true };

async function mockDirectory(page: Page, schools = [jiangnan, pku, tju]) {
  await page.route('**/api/v1/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/v1/schools') return route.fulfill({ json: schools });
    if (pathname === '/api/v1/map/markers') return route.fulfill({ json: { markers: [] } });
    if (pathname === '/api/v1/schools/current/settings') return route.fulfill({ json: {} });
    if (pathname === '/api/v1/me/memberships') {
      return route.fulfill({ json: [{ school_id: jiangnan.id, school: jiangnan, status: 'active', is_default: true, role: 'member' }] });
    }
    if (pathname === '/api/v1/notifications/unread-count') return route.fulfill({ json: { unread_count: 0 } });
    return route.fulfill({ json: [] });
  });
}

async function visitHome(page: Page, path: string, schoolCode: string, schoolName: string) {
  await page.goto(path);
  await expect(page).toHaveURL((url) => url.pathname === '/map' && url.searchParams.get('school') === schoolCode);
  await expect(page.getByText(schoolName, { exact: true }).first()).toBeVisible();
}

test('访客直接打开首页进入北京大学，即使保留了其他校区的缓存', async ({ page }) => {
  await mockDirectory(page);
  await page.addInitScript((school) => {
    localStorage.setItem('campus-storage', JSON.stringify({
      state: { currentSchoolId: school.id, currentSchoolCode: school.code, currentSchoolName: school.name },
      version: 0,
    }));
  }, jiangnan);

  await visitHome(page, '/', pku.code, pku.name);
});

test('指定校区的首页链接保留查询参数', async ({ page }) => {
  await mockDirectory(page);

  await visitHome(page, '/?school=tju&ref=preview', tju.code, tju.name);
  await expect(page).toHaveURL((url) => url.searchParams.get('ref') === 'preview');
});

test('已登录用户打开首页仍使用其学校', async ({ page }) => {
  await mockDirectory(page);
  await page.addInitScript((school) => {
    localStorage.setItem('auth-storage', JSON.stringify({
      state: {
        isAuthenticated: true,
        accessToken: 'home-school-test-token',
        refreshToken: 'home-school-test-refresh',
        user: { id: 2, nickname: '测试用户', school_id: school.id, role: 'user', onboarding_completed: true },
      },
      version: 0,
    }));
  }, jiangnan);

  await visitHome(page, '/', jiangnan.code, jiangnan.name);
});

test('目录里没有北京大学时首页仍能打开可用校区', async ({ page }) => {
  await mockDirectory(page, [jiangnan, tju]);

  await visitHome(page, '/', jiangnan.code, jiangnan.name);
});

test('学校参数同步保留个人中心分区和其他参数', async ({ page }) => {
  await mockDirectory(page);
  await page.goto('/profile?ref=campus-check#campus');
  await expect(page).toHaveURL((url) =>
    url.pathname === '/profile'
    && url.searchParams.get('school') === jiangnan.code
    && url.searchParams.get('ref') === 'campus-check'
    && url.hash === '#campus'
  );
});

test('登录页保留返回帖子所需的校区参数', async ({ page }) => {
  await mockDirectory(page);
  const redirect = '/posts/42?school=jiangnan';
  await page.route('**/api/v1/auth/login', (route) => route.fulfill({
    json: {
      access_token: 'school-login-test-token',
      refresh_token: 'school-login-test-refresh',
      user: { id: 2, nickname: '测试用户', school_id: jiangnan.id, role: 'user', onboarding_completed: true },
    },
  }));
  await page.goto(`/login?redirect=${encodeURIComponent(redirect)}`);
  await page.getByRole('button', { name: '密码登录' }).click();
  await page.getByRole('textbox', { name: '手机号' }).fill('13900000002');
  await page.getByRole('textbox', { name: '密码', exact: true }).fill('test-password');
  await expect(page).toHaveURL((url) => url.searchParams.get('redirect') === redirect && !url.searchParams.has('school'));
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/posts/42' && url.searchParams.get('school') === jiangnan.code);
  await expect(page.getByRole('link', { name: /个人中心/ })).toBeVisible();
});
