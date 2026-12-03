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

for (const [code, status, expected] of [
  ['CAPTCHA_INVALID', 400, 'Security check was not accepted'],
  ['CAPTCHA_UNAVAILABLE', 503, 'Security check is temporarily unavailable'],
]) test(`server ${code} has actionable safe login feedback`, async ({page}) => {
  await page.route('**/api/auth/**', route => route.fulfill({status: route.request().url().endsWith('/login') ? status : 401, contentType:'application/json',body:JSON.stringify({error:{code,message:'Do not echo raw service content'}})}));
  await page.goto('/#/login');
  await page.getByLabel('Email address',{exact:true}).fill('member@example.test');
  await page.getByLabel('Password',{exact:true}).fill('SyntheticPassword123!');
  await page.getByRole('button',{name:'Continue',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText(expected);
  await expect(page.getByRole('alert')).not.toContainText('Do not echo');
  await expect(page.getByLabel('Sign out')).toHaveCount(0);
});

for (const state of ['pending','rejected','suspended']) test(`${state} sign-in refuses access without disclosing server account state`, async ({page}) => {
  await page.route('**/api/auth/**', route => route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:{code:'INVALID_CREDENTIALS',message:'Private account state: '+state}})}));
  await page.goto('/#/login');
  await page.getByLabel('Email address',{exact:true}).fill('member@example.test');
  await page.getByLabel('Password',{exact:true}).fill('SyntheticPassword123!');
  await page.getByRole('button',{name:'Continue',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Sign-in was not accepted');
  await expect(page.getByRole('alert')).not.toContainText('Private account state');
  await expect(page.getByLabel('Sign out')).toHaveCount(0);
});
test('expired server session returns protected navigation to sign-in', async ({page}) => {
  await page.route('**/api/auth/**', route => route.fulfill({status:401,contentType:'application/json',body:'{}'}));
  await page.goto('/#/dashboard/profile');
  await expect(page).toHaveURL(/#\/login$/);
  await expect(page.getByRole('heading',{name:'Welcome back.'})).toBeVisible();
  await expect(page.getByRole('form',{name:'Edit profile'})).toHaveCount(0);
});

test('reset CAPTCHA refusal is not reported as an expired reset link', async ({page}) => {
  await page.route('**/api/auth/**', route => route.fulfill({status:route.request().url().endsWith('/reset') ? 400 : 401,contentType:'application/json',body:JSON.stringify({error:{code:'CAPTCHA_INVALID'}})}));
  await page.goto('/#/reset-password?token='+'a'.repeat(64));
  await page.getByLabel('New password',{exact:true}).fill('SyntheticPassword123!');
  await page.getByLabel('Confirm new password').fill('SyntheticPassword123!');
  await page.getByRole('button',{name:'Update password',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Security check was not accepted');
  await expect(page.getByRole('alert')).not.toContainText('already used');
});

test('activation blocks nine characters and submits the agreed ten-character minimum', async ({page}) => {
  const payloads = [];
  await page.route('http://127.0.0.1:4173/api/**', route => {
    if (route.request().url().endsWith('/auth/activate-student')) {
      payloads.push(route.request().postDataJSON());
      return route.fulfill({status:200,contentType:'application/json',body:'{"message":"Accepted"}'});
    }
    return route.fulfill({status:401,contentType:'application/json',body:'{}'});
  });
  await page.goto('/#/activate-student?token='+'a'.repeat(64));
  const password=page.getByLabel('New password',{exact:true});
  const confirm=page.getByLabel('Confirm new password');
  await password.fill('Boundary9');
  await confirm.fill('Boundary9');
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Activate account',exact:true}).click();
  expect(await password.evaluate(el=>el.validity.tooShort)).toBe(true);
  expect(payloads).toHaveLength(0);
  await password.fill('Boundary10');
  await confirm.fill('Boundary10');
  await page.getByRole('button',{name:'Activate account',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Student account activated');
  expect(payloads).toHaveLength(1);
  expect(payloads[0].password).toHaveLength(10);
});

test('activation input limits typing to 128 characters without sending confirmation', async ({page}) => {
  let payload;
  await page.route('http://127.0.0.1:4173/api/**', route => {
    if (route.request().url().endsWith('/auth/activate-student')) {
      payload=route.request().postDataJSON();
      return route.fulfill({status:200,contentType:'application/json',body:'{"message":"Accepted"}'});
    }
    return route.fulfill({status:401,contentType:'application/json',body:'{}'});
  });
  await page.goto('/#/activate-student?token='+'a'.repeat(64));
  const password=page.getByLabel('New password',{exact:true});
  await password.fill('A'.repeat(128));
  await password.press('End');
  await password.pressSequentially('Z');
  await expect(password).toHaveValue('A'.repeat(128));
  await page.getByLabel('Confirm new password').fill('A'.repeat(128));
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Activate account',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Student account activated');
  expect(payload.password).toHaveLength(128);
  expect(payload).not.toHaveProperty('confirm');
});

for (const [code, expected] of [['CAPTCHA_INVALID','Complete the Cloudflare check again'],['INVALID_INVITATION','exact invited email address']]) test(`invitation ${code} explains the refusal without revealing service data`,async({page})=>{
 await page.route('http://127.0.0.1:4173/api/**',route=>route.fulfill({status:route.request().method()==='POST'?400:401,contentType:'application/json',body:JSON.stringify({error:{code,message:'private provider data'}})}));
 await page.goto('/#/accept-invitation?invite='+'a'.repeat(64));
 for(const [label,value] of Object.entries({'Full name':'Synthetic Admin',Username:'synthetic_admin','Invited email address':'admin@example.test',Password:'SyntheticPassword123!','Confirm password':'SyntheticPassword123!'}))await page.getByLabel(label,{exact:true}).fill(value);
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Accept invitation',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText(expected);
 await expect(page.getByRole('alert')).not.toContainText('private provider data');
 await expect(page.getByRole('status').filter({hasText:'Invitation registration accepted'})).toHaveCount(0);
 await expect(page.getByLabel('Password',{exact:true})).toHaveValue('');
});
