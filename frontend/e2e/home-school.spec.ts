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

test('切换学校按代码排序且 Home、End 和回车沿用显示顺序', async ({ page }) => {
  await mockDirectory(page, [tju, pku, jiangnan]);
  await visitHome(page, '/', pku.code, pku.name);
  await page.getByRole('button', { name: /当前学校：北京大学/ }).click();
  const options = page.getByRole('listbox').getByRole('option');
  await expect(options).toHaveText([/江南大学.*jiangnan/s, /北京大学.*pku/s, /天津大学.*tju/s]);
  await expect(options.nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(options.nth(2)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(options.first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL((url) => url.searchParams.get('school') === 'jiangnan');
});

test('游客的个人中心链接保留原学校与账户分区', async ({ page }) => {
  await mockDirectory(page);
  const target = '/profile?school=pku#account-settings';
  await page.goto(target);
  await expect(page).toHaveURL((url) =>
    url.pathname === '/login'
    && url.searchParams.get('school') === pku.code
    && url.searchParams.get('redirect') === target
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

test('游客切校保留搜索词，旧校搜索响应无法覆盖新校', async ({ page }) => {
  await mockDirectory(page);
  let joins = 0;
  await page.route('**/api/v1/schools/*/join', (route) => {
    joins += 1;
    return route.fulfill({ status: 401, json: { detail: '游客不应加入学校' } });
  });

  let releaseOldSearch!: () => void;
  const waitForSwitch = new Promise<void>((resolve) => { releaseOldSearch = resolve; });
  const searchApi = /\/api\/v1\/search(?:\?.*)?$/;
  await page.route(searchApi, async (route) => {
    if (await route.request().headerValue('x-school-code') === jiangnan.code) await waitForSwitch;
    await route.fulfill({ json: { items: [], total: 0, page: 1, page_size: 20, total_pages: 0, has_more: false } });
  });

  const pending = page.waitForRequest(searchApi);
  await page.goto('/search?school=jiangnan&keyword=图书馆&location_id=42&category_id=12');
  const oldRequest = await pending;
  try {
    await page.getByRole('button', { name: /当前学校：江南大学/ }).click();
    await page.getByRole('option', { name: /北京大学/ }).click();
    await expect(page.getByRole('button', { name: /当前学校：北京大学/ })).toBeVisible();
  } finally {
    releaseOldSearch();
  }

  const oldResponse = await oldRequest.response();
  await oldResponse?.finished();
  await expect(page).toHaveURL((url) =>
    url.searchParams.get('school') === pku.code
    && url.searchParams.get('keyword') === '图书馆'
    && !url.searchParams.has('category_id')
    && !url.searchParams.has('location_id')
  );
  expect(joins).toBe(0);
});

test('页头迁移确认完整显示在矮屏内，失败后可重试', async ({ page }) => {
  await mockDirectory(page);
  await page.setViewportSize({ width: 320, height: 450 });
  await page.addInitScript((school) => {
    localStorage.setItem('auth-storage', JSON.stringify({
      state: {
        isAuthenticated: true,
        accessToken: 'school-migration-test-token',
        refreshToken: 'school-migration-test-refresh',
        user: {
          id: 2, nickname: '测试用户', school_id: school.id, registration_school_id: school.id,
          role: 'user', campus_verified: true, onboarding_completed: true,
        },
      },
      version: 0,
    }));
  }, jiangnan);

  let attempts = 0;
  await page.route('**/api/v1/schools/pku/join', (route) => {
    attempts += 1;
    if (attempts === 1) return route.fulfill({ status: 409, json: { detail: '请重试切换' } });
    return route.fulfill({
      json: {
        already_member: false,
        switched: true,
        membership: { id: 1, school_id: pku.id, school: pku, status: 'active', is_default: true, role: 'member' },
      },
    });
  });

  await page.goto('/search?school=jiangnan');
  const trigger = page.getByRole('button', { name: /当前学校：江南大学/ });
  const openConfirmation = async () => {
    await trigger.click();
    await page.getByRole('option', { name: /北京大学/ }).click();
  };
  const dialog = page.getByRole('dialog', { name: '切换学校', exact: true });
  const confirm = dialog.getByRole('button', { name: '确认切换', exact: true });

  await openConfirmation();
  await expect(dialog.getByRole('heading', { name: '北京大学', exact: true })).toBeVisible();
  await expect.poll(async () => dialog.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return bounds.top >= 8 && bounds.left >= 8
      && bounds.bottom <= innerHeight - 8 && bounds.right <= innerWidth - 8;
  })).toBe(true);
  await expect(confirm).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(attempts).toBe(0);

  await openConfirmation();
  await confirm.click();
  await expect(dialog.getByRole('alert')).toHaveText('请重试切换');
  await expect(trigger).toBeVisible();
  await confirm.click();
  await expect(page).toHaveURL((url) => url.searchParams.get('school') === pku.code);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: /当前学校：北京大学/ })).toBeVisible();
  expect(attempts).toBe(2);
});
