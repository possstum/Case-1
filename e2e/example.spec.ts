import { test, expect } from '@playwright/test';

test('has title', async ({ page }) => {
    await page.goto('/en');

    await expect(page).toHaveTitle(/Antigravity/i);
});

test('login page loads', async ({ page }) => {
    await page.goto('/en/login');

    // Custom i18n title we added
    await expect(page.locator('h1')).toContainText('Login');
});
