import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { readTestDatabaseUrl } from '../../scripts/test-database-url.js';
import { createDatabase } from '../../src/database.js';
import { hashToken } from '../../src/security.js';

test('local administrator completes the notification workflow in a browser', async ({
  page,
  context,
  request,
}) => {
  const database = createDatabase(readTestDatabaseUrl());
  const organizationName = 'Browser test ' + randomUUID();
  let organizationId: string | undefined;
  let sessionHash: string | undefined;
  try {
    await page.goto('/login');
    await expect(
      page.getByRole('heading', { name: 'Welcome to NotifyFlow' }),
    ).toBeVisible();
    await page.getByLabel('Admin password').fill('browser-test-password-only');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Overview', exact: true }),
    ).toBeVisible();
    const cookie = (await context.cookies()).find(
      (item) => item.name === 'notifyflow_session',
    );
    expect(cookie?.httpOnly).toBe(true);
    sessionHash = hashToken(cookie!.value);
    await page
      .getByRole('link', { name: 'Organizations', exact: true })
      .click();
    await page.getByLabel('Organization name').fill(organizationName);
    await page
      .getByRole('button', { name: 'Create organization', exact: true })
      .click();
    await expect(page.getByLabel('Active organization')).toContainText(
      organizationName,
    );
    organizationId = (
      await database.organization.findFirstOrThrow({
        where: { name: organizationName },
      })
    ).id;
    await page.getByRole('link', { name: 'Templates', exact: true }).click();
    await page.getByLabel('Template name').fill('Welcome template');
    await page.getByLabel('Subject', { exact: true }).fill('Browser workflow');
    await page
      .getByLabel('Message', { exact: true })
      .fill('Hello from a real browser and PostgreSQL.');
    await page
      .getByRole('button', { name: 'Create template', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Welcome template', exact: true }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'API keys', exact: true }).click();
    await page.getByLabel('Key name').fill('Browser integration');
    await page
      .getByRole('button', { name: 'Generate key', exact: true })
      .click();
    const rawKey = (await page.locator('.key-value').textContent())!;
    expect(rawKey).toMatch(/^nf_[a-f0-9]{64}$/);
    await page
      .getByRole('button', { name: 'Dismiss key', exact: true })
      .click();
    await expect(page.locator('.key-value')).toHaveCount(0);
    await page
      .getByRole('link', { name: 'Send notification', exact: true })
      .click();
    await page.getByLabel('Recipient email').fill('browser@example.com');
    await page
      .getByLabel('Email template')
      .selectOption({ label: 'Welcome template' });
    await expect(page.getByLabel('Subject', { exact: true })).toHaveValue(
      'Browser workflow',
    );
    await expect(page.locator('.email-preview h3')).toHaveText(
      'Browser workflow',
    );
    await page
      .getByRole('button', { name: 'Send notification', exact: true })
      .click();
    await expect(
      page.getByText('Notification accepted; delivery is queued.', {
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole('link', { name: /View notification and delivery attempts/ })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Delivery attempts', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: /Attempt 1/ }),
    ).toBeVisible();
    await expect(page.getByText('Sent', { exact: true })).toHaveCount(2);
    await page.getByRole('link', { name: 'Overview', exact: true }).click();
    await expect(
      page
        .locator('.stat')
        .filter({ hasText: 'Total notifications' })
        .locator('dd'),
    ).toContainText('1');
    await page.getByRole('link', { name: 'History', exact: true }).click();
    await page
      .getByRole('combobox', { name: 'Status', exact: true })
      .selectOption('SENT');
    await page
      .getByRole('combobox', { name: 'Channel', exact: true })
      .selectOption('EMAIL');
    await expect(
      page.getByRole('link', { name: 'Browser workflow', exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByRole('heading', { name: 'Notification history', exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      )
      .toBe(true);
    await page.reload();
    // Selection is in memory; a reload may choose another pre-existing test
    // organization. Re-select only this run's workspace instead of assuming
    // that the isolated test database is empty.
    await page.getByLabel('Active organization').selectOption(organizationId);
    await expect(
      page.getByRole('link', { name: 'Browser workflow', exact: true }),
    ).toBeVisible();
    const external = await request.get('/api/v1/notifications', {
      headers: { Authorization: 'Bearer ' + rawKey },
    });
    expect(external.status()).toBe(200);
    expect((await external.json()).pagination.total).toBe(1);
    const mobileNav = page.locator('.mobile-navigation > summary');
    if (await mobileNav.isVisible()) {
      await mobileNav.click();
    }
    await page.getByRole('link', { name: 'API keys', exact: true }).click();
    await page.getByRole('button', { name: 'Revoke key', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Revoked', exact: true }),
    ).toBeDisabled();
    expect(
      (
        await request.get('/api/v1/notifications', {
          headers: { Authorization: 'Bearer ' + rawKey },
        })
      ).status(),
    ).toBe(401);
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Welcome to NotifyFlow' }),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByLabel('Admin password')).toBeVisible();
  } finally {
    // Target only this test's organization/session; no reset or truncate.
    const owned = organizationId
      ? { id: organizationId }
      : { name: organizationName };
    const organization = await database.organization.findFirst({
      where: owned,
    });
    if (organization) {
      await database.notification.deleteMany({
        where: { organizationId: organization.id },
      });
      await database.emailTemplate.deleteMany({
        where: { organizationId: organization.id },
      });
      await database.organization.delete({ where: { id: organization.id } });
    }
    if (sessionHash)
      await database.adminSession.deleteMany({
        where: { tokenHash: sessionHash },
      });
    await database.$disconnect();
  }
});
