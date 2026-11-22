/* global document, getComputedStyle, innerWidth */
import { chromium, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fixtureResponse } from './audit-fixtures.mjs';

const base = process.env.AUDIT_BASE_URL ?? 'http://127.0.0.1:5173';
const out = fileURLToPath(
  new URL('../.hallmark/screenshots/', import.meta.url),
);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ reducedMotion: 'reduce' });
const errors = [];
const measurements = [];
let mode = 'full';
let loggedIn = true;
page.on('pageerror', (error) => errors.push(error.message));
await page.route('**/api/**', async (route) => {
  const path = new URL(route.request().url()).pathname;
  if (mode === 'error' && path.startsWith('/api/v1/')) {
    return route.fulfill({
      status: 503,
      json: { error: { message: 'Sample service unavailable. Try Refresh.' } },
    });
  }
  if (mode === 'loading' && path.startsWith('/api/v1/'))
    await new Promise((resolve) => setTimeout(resolve, 1200));
  return route.fulfill({
    status: !loggedIn && path === '/api/admin/session' ? 401 : 200,
    json: fixtureResponse(route.request().url(), {
      loggedIn,
      mode,
      method: route.request().method(),
    }),
  });
});

try {
  const screens = [
    ['overview', '/'],
    ['overview-collapsed', '/'],
    ['history', '/notifications'],
    ['details-unknown', '/notifications/notification-3'],
    ['details-failed', '/notifications/notification-2'],
    ['send', '/send'],
    ['details-pending', '/notifications/notification-4'],
    ['details-sent', '/notifications/notification-1'],
    ['templates', '/templates'],
    ['organizations', '/organizations'],
    ['api-keys', '/api-keys'],
    ['login', '/login'],
    ['landing', '/welcome'],
  ];
  for (const [name, path] of screens) {
    console.log(`Inspecting ${name}`);
    loggedIn = name !== 'login' && name !== 'landing';
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(base + path);
    await page.locator('h1').waitFor();
    if (name.startsWith('overview'))
      await page.locator('.stat').first().waitFor();
    if (name === 'overview-collapsed')
      await page.getByRole('button', { name: 'Collapse navigation' }).click();
    await page.evaluate(() => document.fonts.ready);
    expect(
      await page.evaluate(() => document.fonts.check('500 16px Manrope')),
    ).toBe(true);
    if (name.startsWith('details'))
      await page.locator('.outcome-card').waitFor();
    if (name === 'history') await page.locator('tbody tr').first().waitFor();
    for (const width of [320, 375, 414, 768, 1024, 1280, 1440, 1920]) {
      await page.setViewportSize({
        width,
        height: width === 1920 ? 1080 : width === 1440 ? 900 : 800,
      });
      const result = await page.evaluate(() => {
        const visible = (el) =>
          el.getClientRects().length &&
          getComputedStyle(el).visibility !== 'hidden';
        const controls = [
          ...document.querySelectorAll(
            'button, input, select, summary, .row-action, .mobile-navigation nav a',
          ),
        ].filter(visible);
        const rgba = (color) => {
          const channels = color.match(/[\d.]+/g).map(Number);
          return [channels[0], channels[1], channels[2], channels[3] ?? 1];
        };
        const background = (el) => {
          const parents = [];
          for (let node = el; node; node = node.parentElement)
            parents.unshift(node);
          return parents.reduce(
            (surface, node) => {
              const color = rgba(getComputedStyle(node).backgroundColor);
              return color
                .slice(0, 3)
                .map(
                  (channel, index) =>
                    channel * color[3] + surface[index] * (1 - color[3]),
                );
            },
            [255, 255, 255],
          );
        };
        const luminance = (rgb) =>
          rgb
            .map((v) => v / 255)
            .map((v) =>
              v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
            )
            .reduce(
              (total, v, i) => total + v * [0.2126, 0.7152, 0.0722][i],
              0,
            );
        const contrast = (foreground, surface) => {
          const a = luminance(foreground),
            b = luminance(surface);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        };
        const text = [...document.querySelectorAll('body *')].filter(
          (el) =>
            visible(el) &&
            !el.closest(':disabled') &&
            [...el.childNodes].some(
              (node) => node.nodeType === 3 && node.textContent.trim(),
            ),
        );
        const contrastFailures = text
          .map((el) => ({
            text: el.textContent.trim().slice(0, 70),
            ratio: contrast(
              rgba(getComputedStyle(el).color).slice(0, 3),
              background(el),
            ),
          }))
          .filter((r) => r.ratio < 4.5);
        const fieldContrastFailures = [
          ...document.querySelectorAll('input,select,textarea'),
        ]
          .filter((el) => visible(el) && !el.disabled)
          .map((el) => ({
            name: el.id,
            ratio: contrast(
              rgba(getComputedStyle(el).borderTopColor).slice(0, 3),
              background(el),
            ),
          }))
          .filter((r) => r.ratio < 3);
        return {
          width: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          smallControls: controls
            .map((el) => ({
              name: el.getAttribute('aria-label') ?? el.textContent.trim(),
              width: el.getBoundingClientRect().width,
              height: el.getBoundingClientRect().height,
            }))
            .filter((r) => r.height < 44 || r.width < 44),
          rowOverflow: [...document.querySelectorAll('tbody tr')]
            .filter(visible)
            .some((el) => el.getBoundingClientRect().right > innerWidth),
          activityY: document
            .querySelector('.activity-card')
            ?.getBoundingClientRect().y,
          contrastFailures,
          fieldContrastFailures,
        };
      });
      measurements.push({ name, ...result });
      expect(
        result.documentWidth,
        `${name} at ${width}px: page overflow`,
      ).toBeLessThanOrEqual(width);
      expect(result.rowOverflow, `${name} at ${width}px: record overflow`).toBe(
        false,
      );
      expect(
        result.smallControls,
        `${name} at ${width}px: touch targets`,
      ).toEqual([]);
      if (name.startsWith('overview') && width > 960) {
        expect(
          await page
            .locator('.sidebar')
            .evaluate((el) => getComputedStyle(el).position),
        ).toBe('relative');
        if (name === 'overview-collapsed')
          expect(
            (await page.locator('.sidebar').boundingBox()).width,
          ).toBeLessThan(100);
      }
      expect(
        result.contrastFailures,
        `${name} at ${width}px: text contrast`,
      ).toEqual([]);
      expect(
        result.fieldContrastFailures,
        `${name} at ${width}px: field contrast`,
      ).toEqual([]);
      if ([320, 375, 1280, 1440, 1920].includes(width))
        await page.screenshot({
          path: `${out}/${name}-${width}.png`,
          fullPage: true,
        });
      if (name === 'send') {
        const submit = page.getByRole('button', {
          name: 'Send notification',
          exact: true,
        });
        expect((await submit.boundingBox()).y).toBeLessThan(400);
      }
    }
  }
  // Native disclosure navigation is operable from the keyboard and exposes every destination.
  loggedIn = true;
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(base + '/notifications');
  await page.locator('tbody tr').first().waitFor();
  const menu = page.locator('.mobile-navigation > summary');
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('navigation', { name: 'Mobile navigation' }),
  ).toBeVisible();
  await page.screenshot({ path: `${out}/mobile-menu-375.png`, fullPage: true });
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await expect(page.locator('.mobile-navigation')).not.toHaveAttribute(
    'open',
    '',
  );
  await menu.click();
  await page
    .getByRole('navigation', { name: 'Mobile navigation' })
    .getByRole('link', { name: 'Templates' })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Email templates', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.mobile-navigation')).not.toHaveAttribute(
    'open',
    '',
  );

  // Verify URL state restoration and real form association without touching a backend.
  await page.goto(base + '/notifications?status=FAILED&channel=EMAIL');
  await page.locator('tbody tr').first().waitFor();
  await page.locator('.notification-title a').first().click();
  await page
    .getByRole('link', { name: 'Notification history', exact: true })
    .click();
  await expect(page.getByLabel('Status', { exact: true })).toHaveValue(
    'FAILED',
  );
  await expect(page.getByLabel('Channel', { exact: true })).toHaveValue(
    'EMAIL',
  );
  await page.goto(base + '/send');
  await page.getByLabel('Recipient email').fill('person@example.com');
  await page.getByLabel('Subject', { exact: true }).fill('A sample email');
  await page
    .getByLabel('Message', { exact: true })
    .fill('This request is intercepted by the visual audit.');
  await page.screenshot({ path: `${out}/send-filled-375.png`, fullPage: true });
  await page
    .getByRole('button', { name: 'Send notification', exact: true })
    .click();
  await expect(
    page.getByText('Notification accepted; delivery is queued.'),
  ).toBeVisible();
  await page.screenshot({ path: `${out}/send-result-375.png`, fullPage: true });

  for (const state of ['empty', 'error', 'long', 'no-organization']) {
    mode = state;
    await page.goto(
      base +
        (state === 'empty' ? '/notifications?status=FAILED' : '/notifications'),
    );
    await page.locator('h1').waitFor();
    if (state === 'empty')
      await expect(page.getByText('No matching notifications')).toBeVisible();
    if (state === 'error') await expect(page.getByRole('alert')).toBeVisible();
    if (state === 'long') await page.locator('tbody tr').first().waitFor();
    await page.screenshot({
      path: `${out}/history-${state}-375.png`,
      fullPage: true,
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
  }
  mode = 'loading';
  await page.goto(base + '/notifications');
  await page.getByText('Loading notifications…', { exact: true }).waitFor();
  await page.screenshot({
    path: `${out}/history-loading-375.png`,
    fullPage: true,
  });
  await page.locator('tbody tr').first().waitFor();
  mode = 'full';
  loggedIn = false;
  await page.goto(base + '/login');
  await page.getByLabel('Admin password', { exact: true }).focus();
  expect(
    await page
      .locator('#admin-password')
      .evaluate((el) => getComputedStyle(el).outlineStyle),
  ).toBe('solid');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(
    page.getByLabel('Admin password', { exact: true }),
  ).toHaveAttribute('type', 'text');
  await page.keyboard.press('Tab');
  expect(
    await page.evaluate(() => document.activeElement.textContent.trim()),
  ).toBe('Sign in');
  await page.screenshot({ path: `${out}/login-focus-375.png`, fullPage: true });
  expect(errors).toEqual([]);
  await writeFile(
    `${out}/measurements.json`,
    JSON.stringify({ measurements, errors }, null, 2),
  );
  console.log(
    `Verified ${measurements.length} screen/width combinations, keyboard navigation, URL restoration, submit association and recovery states. Screenshots: ${out}`,
  );
} finally {
  await browser.close();
}
