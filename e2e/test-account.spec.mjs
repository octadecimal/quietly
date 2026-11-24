import { test, expect } from './fixture.mjs';

test.use({ testAccount: true });

test('signs in with the test username and goes straight to discovery', async ({ page, origin }) => {
  await page.goto(origin);
  await page.getByLabel('Email or username').fill('test');
  await page.getByLabel('Password').fill('test');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Find your kind of company.' })).toBeVisible();
  await expect(page.getByRole('article').first()).toBeVisible();
});
