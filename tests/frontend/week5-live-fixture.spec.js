import { test, expect } from '@playwright/test';
import { startBrowserAuthFixture } from '../../apps/api/test-support/browser-auth-fixture.js';

test('Week 5 browser exercises admin invitations, student activation, OTP and reset', async ({ page, baseURL }, info) => {
  const fixture = await startBrowserAuthFixture(baseURL, { week5: true });
  const email = 'st78-admin@example.test';
  const password = 'SyntheticAdminPassword123!';
  const newPassword = 'SyntheticReplacement123!';
  const capture = async subject => {
    const { messages } = await fixture.dispatchVerificationMail();
    const message = messages.find(item => item.subject.includes(subject));
    expect(Boolean(message)).toBe(true);
    return message.textContent;
  };
  const link = body => body.split(/\s+/).find(part => part.startsWith(baseURL));
  try {
    expect(await fixture.bootstrapAdmin()).toBe(true);
    await page.goto(link(await capture('administrator invitation')));
    for (const [label, value] of Object.entries({
      'Full name': 'Synthetic Admin', Username: 'st78_admin', 'Invited email address': email,
      Password: password, 'Confirm password': password
    })) await page.getByLabel(label, { exact: true }).fill(value);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Accept invitation', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Invitation registration accepted');
    await page.screenshot({ path: info.outputPath('01-invitation-accepted.png') });

    await page.goto(link(await capture('Verify')));
    await page.getByRole('button', { name: 'Verify my email' }).click();
    await expect(page.getByRole('status')).toContainText('Email verified');

    const login = async secret => {
      await page.goto('/#/login');
      await page.getByLabel('Email address', { exact: true }).fill(email);
      await page.getByLabel('Password', { exact: true }).fill(secret);
      await page.getByRole('button', { name: 'Continue', exact: false }).click();
      await expect(page).toHaveURL(/#\/otp/);
      expect((await page.request.get('/api/auth/me')).status()).toBe(401);
      const otp = (await capture('sign-in code')).match(/\d{6}$/)[0];
      await page.getByLabel('Six-digit code').fill(otp);
      await page.getByRole('button', { name: 'Verify and sign in' }).click();
      await expect(page).toHaveURL(/#\/dashboard/);
      expect((await page.request.get('/api/auth/me')).status()).toBe(200);
    };

    await login(password);
    await page.goto('/#/dashboard/operations');
    await page.getByRole('button', { name: 'Confirm identity for sensitive actions' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Current password').fill(password);
    await dialog.getByRole('button', { name: 'Confirm identity', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('02-admin-operations.png') });

    const studentEmail = 'st109-student@example.test';
    const studentPassword = 'SyntheticStudentPassword123!';
    const adminPost = (path, data) => page.request.post(path, { headers: { origin: baseURL }, data });
    const subjects = await (await page.request.get('/api/subjects')).json();
    const subject = subjects.find(item => item.name === 'Synthetic mathematics');
    expect((await adminPost('/api/admin/students', {
      name: 'Synthetic Student', email: studentEmail, username: 'st109_student',
      dob: '2000-01-01', address: 'Synthetic address', subjects: [subject.id]
    })).status()).toBe(201);
    const users = await (await page.request.get('/api/admin/users')).json();
    const student = users.find(user => user.email === studentEmail);
    expect(student.status).toBe('pending');
    expect((await adminPost(`/api/admin/students/${student.id}/activation`, {})).status()).toBe(200);

    const studentContext = await page.context().browser().newContext({ baseURL });
    try {
      const studentPage = await studentContext.newPage();
      await studentPage.goto(link(await capture('Activate your Smart Tutor student account')));
      await studentPage.getByLabel('New password', { exact: true }).fill(studentPassword);
      await studentPage.getByLabel('Confirm new password', { exact: true }).fill(studentPassword);
      await studentPage.getByRole('checkbox').check();
      await studentPage.getByRole('button', { name: 'Activate account' }).click();
      await expect(studentPage.getByRole('status')).toContainText('Student account activated');
      await expect(studentPage).toHaveURL(/#\/activate-student$/);
      expect((await studentPage.request.get('/api/auth/me')).status()).toBe(401);
      await studentPage.screenshot({ path: info.outputPath('st109-student-activated.png') });

      await studentPage.getByRole('link', { name: 'Sign in', exact: true }).last().click();
      await studentPage.getByLabel('Email address', { exact: true }).fill(studentEmail);
      await studentPage.getByLabel('Password', { exact: true }).fill(studentPassword);
      await studentPage.getByRole('button', { name: 'Continue', exact: false }).click();
      await expect(studentPage).toHaveURL(/#\/otp/);
      expect((await studentPage.request.get('/api/auth/me')).status()).toBe(401);
      const otp = (await capture('sign-in code')).match(/\d{6}$/)[0];
      await studentPage.getByLabel('Six-digit code').fill(otp);
      await studentPage.getByRole('button', { name: 'Verify and sign in' }).click();
      await expect(studentPage).toHaveURL(/#\/dashboard/);
      expect((await studentPage.request.get('/api/auth/me')).status()).toBe(200);
    } finally {
      await studentContext.close();
    }

    expect((await page.request.post('/api/admin/invites', {
      headers: { origin: baseURL }, data: { email: 'second-st78-admin@example.test' }
    })).status()).toBe(201);
    const secondInvite = await capture('administrator invitation');
    expect(secondInvite.includes('/#/accept-invitation?invite=')).toBe(true);

    await page.goto('/#/forgot-password');
    await page.getByLabel('Email address').fill(email);
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByRole('status')).toContainText('If this address is eligible');
    await page.goto(link(await capture('Reset your Smart Tutor password')));
    await page.getByLabel('New password', { exact: true }).fill(newPassword);
    await page.getByLabel('Confirm new password').fill(newPassword);
    await page.getByRole('button', { name: 'Update password' }).click();
    await expect(page.getByRole('status')).toContainText('Password updated');
    await expect(page.getByRole('link', { name: 'Log in', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'My dashboard' })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('03-password-updated.png') });
    expect((await page.request.get('/api/auth/me')).status()).toBe(401);
    fixture.advancePastResendCooldown();
    const oldLogin = await page.request.post('/api/auth/login', {
      headers: { origin: baseURL }, data: { email, password }
    });
    expect(oldLogin.status()).toBe(401);
    await login(newPassword);
  } finally {
    await fixture.close();
  }
});
