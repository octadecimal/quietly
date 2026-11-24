import { test, expect } from './fixture.mjs';

test.use({ testAccount: true });

test('a demo like preserves the Discover layout during retry and after the saved state reloads', async ({ page, origin }) => {
  await page.goto(origin);
  await page.getByLabel('Email or username').fill('test');
  await page.getByLabel('Password').fill('test');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Find your kind of company.' })).toBeVisible();
  const grid = page.getByRole('region', { name: 'Discover profiles' });
  const view = grid.getByRole('link', { name: 'View profile for Ada Alden' });
  const initial = grid.getByRole('button', { name: 'Like Ada Alden', exact: true });
  const liked = grid.getByRole('button', { name: 'Liked Ada Alden', exact: true });
  const retry = grid.getByRole('button', { name: 'Retry like Ada Alden', exact: true });
  const layout = () => grid.evaluate(element => {
    const bounds = node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x + scrollX, y + scrollY, width, height];
    };
    return {
      grid: bounds(element),
      cards: [...element.children].map(card => [card.getAttribute('aria-labelledby'), ...bounds(card)]),
    };
  });
  await expect(view).toBeVisible();
  await expect(initial).toHaveCSS('background-color', 'rgb(238, 229, 239)');
  await expect(initial).toHaveCSS('color', 'rgb(113, 82, 116)');
  await expect(initial).toHaveText('♡Like');
  const before = await layout();
  const { width, height } = await initial.boundingBox();
  const failed = Promise.withResolvers();
  const release = Promise.withResolvers();
  let requests = 0;
  await page.route('**/api/likes/demo-seeded-ada-alden', async route => {
    if (++requests === 1) {
      await failed.promise;
      return route.fulfill({ status: 503 });
    }
    await release.promise;
    await route.continue();
  });
  await initial.evaluate(button => { button.click(); button.click(); });
  await expect(view).toHaveCount(1);
  await expect(liked).toBeDisabled();
  await expect(liked).toHaveAttribute('aria-busy', 'true');
  await expect(grid.getByText('Liking Ada Alden…')).toBeAttached();
  await expect(liked).toHaveText('♥Liked');
  await expect(liked).toHaveCSS('background-color', 'rgb(113, 82, 116)');
  await expect(liked).toHaveCSS('opacity', '1');
  expect(await liked.boundingBox()).toMatchObject({ width, height });
  expect(await layout()).toEqual(before);
  await expect.poll(() => requests).toBe(1);

  failed.resolve();
  await expect(retry).toBeEnabled();
  await expect(retry).toHaveCSS('background-color', 'rgb(238, 229, 239)');
  await expect(retry).toHaveCSS('color', 'rgb(113, 82, 116)');
  expect(await retry.boundingBox()).toMatchObject({ width, height });
  expect(await layout()).toEqual(before);
  await retry.click();
  await expect(liked).toHaveAttribute('aria-busy', 'true');

  release.resolve();
  await expect(liked).toBeDisabled();
  await expect(liked).not.toHaveAttribute('aria-busy', 'true');
  await expect(liked).toHaveCSS('background-color', 'rgb(113, 82, 116)');
  await expect(liked).toHaveCSS('opacity', '1');
  expect(await liked.boundingBox()).toMatchObject({ width, height });
  expect(await layout()).toEqual(before);
  expect(requests).toBe(2);
  await expect(page).toHaveURL(/#\/discover$/);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0);

  await page.getByRole('link', { name: 'Matches', exact: true }).click();
  await expect(page.getByText('No matches yet.')).toBeVisible();
  await page.goBack();
  await expect(liked).toBeDisabled();
  await page.reload();
  await expect(liked).toBeDisabled();
  expect(await layout()).toEqual(before);
  await view.click();
  await expect(page.getByRole('button', { name: 'Liked Ada Alden', exact: true })).toBeDisabled();
  await expect(page.getByText('Likes stay pending for testing')).toBeVisible();
  await page.getByRole('link', { name: 'Back to Discover' }).click();
  await expect(liked).toBeDisabled();
  expect(await layout()).toEqual(before);
});
