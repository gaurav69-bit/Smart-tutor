import { test, expect } from '@playwright/test';
import { startBrowserAuthFixture } from '../../apps/api/test-support/browser-auth-fixture.js';

test('ST-78 browser uses real local admin invitation, OTP, reauthentication and reset APIs', async ({ page, baseURL }, info) => {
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

test('ST-78 public tutor detail shows availability from the integrated local API', async ({ page, baseURL }, info) => {
  const fixture = await startBrowserAuthFixture(baseURL, { week5: true });
  try {
    const response = await page.request.get('/api/tutors/' + fixture.tutorId);
    expect(response.status()).toBe(200);
    const tutor = await response.json();
    expect(tutor.availability).toHaveLength(1);
    await page.goto('/#/tutors');
    await expect(page.getByText('Synthetic Mathematics', { exact: true }).last()).toBeVisible();
    await page.getByRole('link', { name: /Get to know Synthetic/ }).click();
    await expect(page.getByRole('heading', { name: 'Synthetic Availability Tutor' })).toBeVisible();
    await expect(page.getByText('No availability published.')).toHaveCount(0);
    const slots = page.locator('aside').filter({ hasText: 'Upcoming availability' }).locator('.list-item');
    await expect(slots).toHaveCount(1);
    await expect(slots.first()).toContainText('—');
    await page.screenshot({ path: info.outputPath('04-public-tutor-availability.png') });
  } finally {
    await fixture.close();
  }
});
