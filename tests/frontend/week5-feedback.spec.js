import { test, expect } from '@playwright/test';

// Intercepted frontend boundary checks; integrated API journeys are run separately.
for (const width of [390, 768, 1440]) test(`teacher typography remains readable at ${width}px`, async ({page}, info) => {
  await page.route('http://127.0.0.1:4173/api/**', route => route.fulfill({status:401,contentType:'application/json',body:'{}'}));
  await page.setViewportSize({width,height:1000});
  for (const route of ['/', '/login', '/forgot-password', '/activate-student']) {
    await page.goto('/#' + route);
    await expect(page.locator('main h1')).toBeVisible();
    const sizes = await page.evaluate(() => ({
      root: parseFloat(getComputedStyle(document.documentElement).fontSize),
      body: parseFloat(getComputedStyle(document.body).fontSize),
      heading: parseFloat(getComputedStyle(document.querySelector('h1')).fontSize),
      paragraph: parseFloat(getComputedStyle(document.querySelector('main p')).fontSize),
      overflow: document.documentElement.scrollWidth > innerWidth,
    }));
    expect(sizes.body).toBeCloseTo(sizes.root * 1.3, 1);
    expect(sizes.paragraph).toBeCloseTo(sizes.root * 1.3, 1);
    expect(sizes.heading).toBeCloseTo(sizes.root * 1.2, 1);
    expect(sizes.overflow).toBe(false);
  }
  await page.screenshot({path:info.outputPath(`activation-${width}.png`),fullPage:true});
});

test('student activation requires matching passwords, explicit API success and no automatic session', async ({page}) => {
  let calls = 0, payload;
  await page.route('http://127.0.0.1:4173/api/**', route => {
    if (route.request().url().endsWith('/auth/activate-student')) {
      calls++; payload = route.request().postDataJSON();
      return route.fulfill({status:200,contentType:'application/json',body:'{"message":"Activated"}'});
    }
    return route.fulfill({status:401,contentType:'application/json',body:'{}'});
  });
  await page.goto('/#/activate-student?token='+'a'.repeat(64));
  await page.getByLabel('New password',{exact:true}).fill('SyntheticPassword123!');
  await page.getByLabel('Confirm new password').fill('DifferentPassword123!');
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Activate account',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Passwords do not match');
  expect(calls).toBe(0);
  await page.getByLabel('Confirm new password').fill('SyntheticPassword123!');
  await page.getByRole('button',{name:'Activate account',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Sign in to continue');
  expect(payload).toEqual({token:'a'.repeat(64),password:'SyntheticPassword123!',terms:true});
  expect(calls).toBe(1);
  await expect(page).not.toHaveURL(/token=/);
  await expect(page.getByLabel('Sign out')).toHaveCount(0);
});
