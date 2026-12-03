// Requires the pinned PR #43 backend fixture. CI copies this test into its checkout.
import {test, expect} from '@playwright/test';
import {startBrowserAuthFixture} from '../../apps/api/test-support/browser-auth-fixture.js';

test('ST-24 admin-enrolled student activates with consent then signs in separately with password and OTP', async ({page, browser, baseURL}, info) => {
  const fixture = await startBrowserAuthFixture(baseURL, {week5:true});
  let recipient;
  const password = 'SyntheticStudentPassword123!';
  const adminPassword = 'SyntheticAdminPassword123!';
  const mail = async subject => {
    const {messages} = await fixture.dispatchVerificationMail();
    const entry = messages.find(m => m.subject.includes(subject));
    expect(entry, `captured local ${subject} mail`).toBeTruthy();
    return entry.textContent;
  };
  const link = body => body.split(/\s+/).find(v=>v.startsWith(baseURL));
  const login = async (tab, email, secret) => {
    await tab.goto('/#/login');
    await tab.getByLabel('Email address',{exact:true}).fill(email);
    await tab.getByLabel('Password',{exact:true}).fill(secret);
    await tab.getByRole('button',{name:'Continue',exact:true}).click();
    await expect(tab).toHaveURL(/#\/otp$/);
    expect((await tab.request.get('/api/auth/me')).status()).toBe(401);
    await tab.getByLabel('Six-digit code').fill((await mail('sign-in code')).match(/\d{6}$/)[0]);
    await tab.getByRole('button',{name:'Verify and sign in'}).click();
    await expect(tab).toHaveURL(/#\/dashboard$/);
  };
  try {
    expect(await fixture.bootstrapAdmin()).toBe(true);
    await page.goto(link(await mail('administrator invitation')));
    for (const [label,value] of Object.entries({'Full name':'Synthetic Coordinator',Username:'st24_admin','Invited email address':'st78-admin@example.test',Password:adminPassword,'Confirm password':adminPassword}))
      await page.getByLabel(label,{exact:true}).fill(value);
    await page.getByRole('checkbox').check();
    await page.getByRole('button',{name:'Accept invitation',exact:true}).click();
    await expect(page.getByRole('status')).toContainText('Invitation registration accepted');
    await page.goto(link(await mail('Verify')));
    await page.getByRole('button',{name:'Verify my email'}).click();
    await expect(page.getByRole('status')).toContainText('Email verified');
    await login(page,'st78-admin@example.test',adminPassword);
    await page.goto('/#/dashboard/users');
    await page.getByRole('button',{name:'Confirm identity for sensitive actions'}).click();
    const dialog=page.getByRole('dialog');
    await dialog.getByLabel('Current password').fill(adminPassword);
    await dialog.getByRole('button',{name:'Confirm identity',exact:true}).click();
    await expect(dialog).toHaveCount(0);
    await page.getByText('Add a student account',{exact:true}).click();
    for (const [label,value] of Object.entries({'Student full name':'Synthetic Enrolled Student','Student username':'st24_enrolled','Student email':'st24-enrolled@example.test','Student date of birth':'2000-01-01','Student address':'Synthetic test address'}))
      await page.getByLabel(label,{exact:true}).fill(value);
    await page.getByLabel('Enrollment subject').selectOption({label:'Synthetic mathematics'});
    await page.getByRole('button',{name:'Create student account',exact:true}).click();
    await expect(page.getByRole('status').filter({hasText:'Pending student record created'})).toBeVisible();
    await page.getByRole('button',{name:'Issue activation',exact:true}).click();
    await expect(page.getByRole('status').filter({hasText:'Invitation queued'})).toBeVisible();
    const activation=link(await mail('Activate your Smart Tutor student account'));
    recipient=await browser.newContext({baseURL});
    const student=await recipient.newPage();
    await student.goto(activation);
    await student.getByLabel('New password',{exact:true}).fill(password);
    await student.getByLabel('Confirm new password').fill(password);
    // Consent is required before submitting; native form validation prevents the request.
    await student.getByRole('button',{name:'Activate account',exact:true}).click();
    await expect(student.getByRole('status')).toHaveCount(0);
    await student.getByRole('checkbox').check();
    await student.getByRole('button',{name:'Activate account',exact:true}).click();
    await expect(student.getByRole('status')).toContainText('Student account activated. Sign in to continue');
    await expect(student).not.toHaveURL(/token=/);
    expect((await student.request.get('/api/auth/me')).status()).toBe(401);
    const users=await (await page.request.get('/api/admin/users')).json();
    const account=users.find(u=>u.email==='st24-enrolled@example.test');
    expect(account.status).toBe('active'); expect(account.verified).toBe(true);
    await student.screenshot({path:info.outputPath('activation-success-no-session.png'),fullPage:true});
    await login(student,'st24-enrolled@example.test',password);
    expect((await student.request.get('/api/auth/me')).status()).toBe(200);
    await student.screenshot({path:info.outputPath('activation-separate-otp-login.png'),fullPage:true});
  } finally { await recipient?.close(); await fixture.close(); }
});
