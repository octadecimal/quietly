import { test, expect } from './fixture.mjs';

test.use({ testAccount: true });

test('the test login goes straight to Discover and can save a demo like without opening chat', async ({ page, origin }) => {
  await page.goto(origin);
  await page.getByLabel('Email or username').fill('test');
  await page.getByLabel('Password').fill('test');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Find your kind of company.' })).toBeVisible();
  const view = page.getByRole('link', { name: 'View profile for Ada Alden' });
  await expect(view).toBeVisible();
  const profilePath = await view.getAttribute('href');

  const release = Promise.withResolvers();
  await page.route('**/api/likes/demo-seeded-ada-alden', async route => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  await page.getByRole('button', { name: 'Like Ada Alden', exact: true }).click();
  await expect(page.getByText('Liking Ada Alden…')).toBeVisible();
  await expect(view).toHaveCount(0);
  release.resolve();
  await expect(page.getByText('You liked Ada Alden.')).toBeVisible();
  await expect(page).toHaveURL(/#\/discover$/);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0);

  await page.getByRole('link', { name: 'Matches', exact: true }).click();
  await expect(page.getByText('No matches yet.')).toBeVisible();
  await page.goto(new URL(profilePath, origin).href);
  await page.reload();
  await expect(page.getByText('You liked Ada Alden.')).toBeVisible();
  await expect(page.getByText('Likes stay pending for testing')).toBeVisible();
});
