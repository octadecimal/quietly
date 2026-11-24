import { fileURLToPath } from 'node:url';
import { test, expect } from './fixture.mjs';

const portraits = [
  'bixie-birch', 'fern-fable', 'juniper-jot', 'lark-lantern',
  'milo-murmur', 'otto-orbit', 'pippin-pause', 'quill-quartz',
];

async function signUp(page, origin, name, gender, preferences) {
  await page.goto(origin);
  await page.getByRole('link', { name: 'Create an account' }).click();
  await page.getByLabel('Email').fill(name.toLowerCase().replaceAll(' ', '-') + '@example.test');
  await page.getByLabel('Password').fill('Synthetic passphrase for Quietly');
  await page.getByLabel('Date of birth').fill('1991-04-05');
  await page.getByLabel('I identify as an introvert').check();
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page.getByRole('heading', { name: 'Make yourself at home.' })).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('City').fill('Paper Harbor');
  await page.getByLabel('Gender', { exact: true }).selectOption(gender);
  for (const label of preferences) await page.getByRole('checkbox', { name: label, exact: true }).check();
  await page.getByText('Optional prompts', { exact: true }).click();
  await page.getByLabel('Ideal weekend').fill('Read a book by the window.');
  await page.getByLabel('Interests').fill('Books, Walking, Tea');
  await page.getByRole('button', { name: 'Save and discover' }).click();
  await expect(page.getByRole('heading', { name: 'Find your kind of company.' })).toBeVisible();
}

async function like(page, name) {
  await page.getByRole('button', { name: 'Like ' + name, exact: true }).click();
}

async function conversation(page, name) {
  await page.getByRole('link', { name: /^Matches/ }).click();
  await page.getByRole('link', { name: new RegExp('Conversation with ' + name) }).click();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
}

async function send(page, message) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(message);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('log', { name: 'Messages' }).getByText(message, { exact: true })).toHaveCount(1);
}

test('two accounts match, send live, recover missed chat and unread, and lose access on block', async ({ browser, origin }) => {
  const firstContext = await browser.newContext();
  const secondContext = await browser.newContext();
  try {
    const alice = await firstContext.newPage();
    const bob = await secondContext.newPage();
    const failures = [];
    for (const page of [alice, bob]) page.on('pageerror', error => failures.push(error.message));
    let allowSocket = true;
    let bobWire;
    await bob.routeWebSocket('**/socket.io/**', route => {
      if (!allowSocket) return route.close({ code: 4001 });
      bobWire = route.connectToServer();
    });

    await signUp(alice, origin, 'Alice Paper', 'woman', ['Man']);
    await signUp(bob, origin, 'Bob Pebble', 'man', ['Woman']);
    // Alice opened Discover before Bob completed his profile.
    await alice.reload();
    await like(alice, 'Bob Pebble');
    await alice.getByRole('link', { name: 'Matches', exact: true }).click();
    await expect(alice.getByText('No matches yet.')).toBeVisible();
    await like(bob, 'Alice Paper');
    await expect(bob.getByRole('heading', { name: 'Alice Paper', exact: true })).toBeVisible();
    await conversation(alice, 'Bob Pebble');
    await expect(bob.getByText('Connected', { exact: true })).toBeVisible();

    await bob.evaluate(() => { document.documentElement.dataset.sameDocument = 'yes'; });
    await send(alice, 'Hello from Alice');
    await expect(bob.getByRole('log', { name: 'Messages' }).getByText('Hello from Alice', { exact: true })).toHaveCount(1);
    await expect(bob.locator('html')).toHaveAttribute('data-same-document', 'yes');
    await expect(bob.getByRole('link', { name: 'Matches', exact: true })).toBeVisible();

    allowSocket = false;
    await bobWire.close({ code: 4001 });
    await expect(bob.getByText('Reconnecting…', { exact: true })).toBeVisible();
    await bob.getByRole('link', { name: 'Discover', exact: true }).click();
    await send(alice, 'Saved while disconnected');
    await expect(bob.getByRole('link', { name: 'Matches', exact: true })).toBeVisible();

    allowSocket = true;
    await expect(bob.getByRole('link', { name: 'Matches, 1 unread' })).toBeVisible({ timeout: 15_000 });
    await conversation(bob, 'Alice Paper');
    const bobLog = bob.getByRole('log', { name: 'Messages' });
    await expect(bobLog.getByText('Saved while disconnected', { exact: true })).toHaveCount(1);
    await expect(bobLog.getByText('Hello from Alice', { exact: true })).toHaveCount(1);
    await expect(bob.getByRole('link', { name: 'Matches', exact: true })).toBeVisible();
    await expect(bob.locator('html')).toHaveAttribute('data-same-document', 'yes');
    await send(bob, 'Hello from Bob');
    await expect(alice.getByRole('log', { name: 'Messages' }).getByText('Hello from Bob', { exact: true })).toHaveCount(1);

    const matchId = new URL(alice.url()).hash.split('/').at(-1);
    await alice.getByRole('button', { name: 'View profile', exact: true }).click();
    await alice.getByRole('dialog').getByRole('button', { name: 'Report', exact: true }).click();
    await alice.getByLabel('Reason').fill('Synthetic report for browser testing.');
    await alice.getByRole('button', { name: 'Submit report' }).click();
    await expect(alice.getByText('Report submitted.')).toBeVisible();
    await alice.getByRole('dialog').getByRole('button', { name: 'Block', exact: true }).click();
    await alice.getByRole('button', { name: 'Block Bob Pebble', exact: true }).click();

    for (const page of [alice, bob]) {
      await expect(page.getByText('No matches yet.')).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0);
      expect((await page.request.get(origin + '/api/matches/' + matchId + '/messages')).status()).toBe(404);
    }
    expect(failures).toEqual([]);
  } finally {
    await firstContext.close();
    await secondContext.close();
  }
});

test('compact discovery uses four and two columns with demo portraits, mobile chat, and unmatch', async ({ page, origin }) => {
  await page.setViewportSize({ width: 1120, height: 900 });
  await signUp(page, origin, 'Rory Teacup', 'nonbinary', ['Woman', 'Man', 'Nonbinary', 'Other']);
  const grid = page.getByRole('region', { name: 'Discover profiles' });
  function columns() {
    return grid.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length);
  }
  await expect.poll(columns).toBe(4);
  await expect(grid.getByRole('article').first().locator('.portrait')).toHaveCSS('height', '125px');
  const images = grid.locator('img');
  await expect.poll(() => images.count()).toBeGreaterThanOrEqual(4);
  await expect.poll(() => images.evaluateAll(elements => elements.every(image => image.complete && image.naturalWidth > 0))).toBe(true);
  const allAssets = await page.evaluate(async slugs => Promise.all(slugs.map(slug => new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve(image.naturalWidth > 0);
    image.onerror = () => resolve(false);
    image.src = '/demo/' + slug + '.png';
  }))), portraits);
  expect(allAssets).toEqual(portraits.map(() => true));
  await expect(grid.getByText('Demo profile').first()).toBeVisible();

  await page.setViewportSize({ width: 375, height: 800 });
  await expect.poll(columns).toBe(2);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  const demo = grid.getByRole('article', { name: /^Milo,/ });
  const view = demo.getByRole('button', { name: 'View profile for Milo Murmur' });
  await view.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: /^Milo Murmur/ })).toBeVisible();
  await expect(dialog.getByText('Ideal weekend', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(view).toBeFocused();

  await like(page, 'Milo Murmur');
  await expect(page.getByText('This is a fictional demo. Messages are saved for testing. Nobody replies.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Milo Murmur', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Conversation with Milo Murmur/ })).toBeHidden();
  await send(page, 'Testing a demo conversation');
  await page.getByRole('link', { name: 'Back to matches' }).click();
  await expect(page.getByRole('link', { name: /Conversation with Milo Murmur/ })).toBeVisible();
  await conversation(page, 'Milo Murmur');
  await expect(page.getByRole('log').getByRole('listitem')).toHaveCount(1);
  const matchId = new URL(page.url()).hash.split('/').at(-1);
  await page.getByRole('button', { name: 'Unmatch', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Keep match' }).click();
  await expect(page.getByRole('log')).toBeVisible();
  await page.getByRole('button', { name: 'Unmatch', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Unmatch Milo Murmur' }).click();
  await expect(page.getByText('No matches yet.')).toBeVisible();
  expect((await page.request.get(origin + '/api/matches/' + matchId + '/messages')).status()).toBe(404);
  await page.getByRole('link', { name: 'Discover' }).click();
  await expect(page.getByRole('button', { name: 'Like Milo Murmur' })).toHaveCount(0);
});

test('profile editing uploads and removes an image, and account deletion asks for confirmation', async ({ page, origin }) => {
  await signUp(page, origin, 'Sky Notebook', 'woman', ['Man']);
  await page.getByRole('link', { name: 'You' }).click();
  await page.getByLabel('City').fill('Ink Harbor');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Profile saved.')).toBeVisible();

  await page.getByLabel('Choose a portrait').setInputFiles(fileURLToPath(new URL(
    '../apps/web/public/demo/fern-fable.png', import.meta.url,
  )));
  await page.getByRole('button', { name: 'Upload photo' }).click();
  const photo = page.getByRole('img', { name: 'Your profile photo' });
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  await page.reload();
  await expect(page.getByLabel('City')).toHaveValue('Ink Harbor');
  await expect(photo).toBeVisible();
  const photoPath = await photo.getAttribute('src');
  await page.getByRole('button', { name: 'Remove photo' }).click();
  await expect(photo).toHaveCount(0);
  expect((await page.request.get(origin + photoPath)).status()).toBe(404);

  await page.getByRole('button', { name: 'Delete account' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Keep account' }).click();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete account' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete my account' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome back.' })).toBeVisible();
  expect((await page.request.get(origin + '/api/auth/me')).status()).toBe(401);
});
