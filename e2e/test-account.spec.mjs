import { test, expect } from './fixture.mjs';

test.use({ testAccount: true });

test('a demo like preserves the Discover layout while saving, removing, and retrying', async ({ page, origin }) => {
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
  let removals = 0;
  const failedRemoval = Promise.withResolvers();
  const releaseRemoval = Promise.withResolvers();
  await page.route('**/api/likes/demo-seeded-ada-alden', async route => {
    if (route.request().method() === 'DELETE') {
      if (++removals === 1) {
        await failedRemoval.promise;
        return route.fulfill({ status: 503 });
      }
      await releaseRemoval.promise;
      return route.continue();
    }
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
  await expect(liked).toBeEnabled();
  await expect(liked).not.toHaveAttribute('aria-busy', 'true');
  await page.mouse.move(0, 0);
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
  await expect(liked).toBeEnabled();
  await page.reload();
  await expect(liked).toBeEnabled();
  expect(await layout()).toEqual(before);
  await view.click();
  await expect(page.getByRole('button', { name: 'Liked Ada Alden', exact: true })).toBeEnabled();
  await expect(page.getByText('Likes stay pending for testing')).toBeVisible();
  await page.getByRole('link', { name: 'Back to Discover' }).click();
  await expect(liked).toBeEnabled();
  expect(await layout()).toEqual(before);

  await liked.evaluate(button => { button.click(); button.click(); });
  await expect(initial).toHaveAttribute('aria-busy', 'true');
  await expect(initial).toBeDisabled();
  await expect(initial).toHaveCSS('background-color', 'rgb(238, 229, 239)');
  await expect(grid.getByText('Removing like for Ada Alden…')).toBeAttached();
  expect(await initial.boundingBox()).toMatchObject({ width, height });
  expect(await layout()).toEqual(before);
  await expect.poll(() => removals).toBe(1);
  failedRemoval.resolve();
  await expect(liked).toBeEnabled();
  await expect(page.getByRole('alert')).toContainText('Could not remove your like for Ada Alden');
  expect(await liked.boundingBox()).toMatchObject({ width, height });
  expect(await layout()).toEqual(before);

  const oldPage = Promise.withResolvers();
  const oldDetail = Promise.withResolvers();
  const releasePage = Promise.withResolvers();
  const releaseDetail = Promise.withResolvers();
  await page.route('**/api/discovery', async route => {
    const response = await route.fetch();
    const { profiles } = await response.json();
    oldPage.resolve(profiles.find(person => person.id === 'demo-seeded-ada-alden').liked);
    await releasePage.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.route('**/api/discovery/demo-seeded-ada-alden', async route => {
    const response = await route.fetch();
    oldDetail.resolve((await response.json()).liked);
    await releaseDetail.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.getByRole('link', { name: 'You', exact: true }).click();
  await page.getByRole('link', { name: 'Discover', exact: true }).click();
  expect(await oldPage.promise).toBe(true);
  await page.getByRole('button', { name: 'Quick view for Ada Alden' }).click();
  expect(await oldDetail.promise).toBe(true);
  await liked.click();
  await expect(initial).toHaveAttribute('aria-busy', 'true');
  releaseRemoval.resolve();
  await expect(initial).toBeEnabled();
  expect(removals).toBe(2);
  expect(requests).toBe(2);
  expect(await layout()).toEqual(before);

  releasePage.resolve();
  await expect(page.getByText('Refreshing profiles…')).toHaveCount(0);
  await expect(initial).toBeEnabled();
  releaseDetail.resolve();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Like Ada Alden', exact: true })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.reload();
  await expect(initial).toBeEnabled();
  expect(await layout()).toEqual(before);
  await view.click();
  const likeOnProfile = page.getByRole('button', { name: 'Like Ada Alden', exact: true });
  await expect(likeOnProfile).toBeEnabled();
  await likeOnProfile.click();
  await expect(page.getByRole('button', { name: 'Liked Ada Alden', exact: true })).toBeEnabled();
  await page.getByRole('link', { name: 'Back to Discover' }).click();
  await expect(liked).toBeEnabled();
  expect(requests).toBe(3);
});
