import { fileURLToPath } from 'node:url';
import { test, expect } from './fixture.mjs';

const portraits = [
  'bixie-birch', 'fern-fable', 'juniper-jot', 'lark-lantern',
  'milo-murmur', 'otto-orbit', 'pippin-pause', 'quill-quartz',
];

async function signUp(page, origin, name, gender, preferences, open = true) {
  if (open) await page.goto(origin);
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
  await page.getByLabel('Bio').fill('I enjoy quiet mornings.');
  await page.getByLabel('Ideal weekend').fill('Read a book by the window.');
  await page.getByLabel('Interests').fill('Books, Walking, Tea');
  await page.getByLabel('Relationship intent').fill('Something long-term');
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
    await alice.getByRole('link', { name: 'View profile for Bob Pebble' }).click();
    await expect(alice.getByRole('heading', { name: /^Bob Pebble,/ })).toBeVisible();
    for (const text of ['Paper Harbor', 'Something long-term', 'A little about me', 'I enjoy quiet mornings.',
      'My ideal weekend', 'Read a book by the window.', 'A few favorite things', 'Books']) {
      await expect(alice.getByText(text, { exact: true })).toBeVisible();
    }
    await like(alice, 'Bob Pebble');
    await expect(alice.getByRole('button', { name: 'Liked Bob Pebble', exact: true })).toBeEnabled();
    await alice.reload();
    await expect(alice.getByRole('button', { name: 'Liked Bob Pebble', exact: true })).toBeEnabled();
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
    await alice.getByRole('textbox', { name: 'Message', exact: true }).fill('Still thinking about this reply');
    await alice.getByRole('button', { name: 'View profile', exact: true }).click();
    await alice.getByRole('dialog').getByRole('button', { name: 'Report', exact: true }).click();
    await expect(alice.getByLabel('Reason')).toBeFocused();
    await alice.getByLabel('Reason').fill('Synthetic report for browser testing.');
    await alice.getByRole('button', { name: 'Submit report' }).click();
    await expect(alice.getByText('Report submitted.')).toBeVisible();
    await alice.getByRole('dialog').getByRole('link', { name: 'Open full profile' }).click();
    await expect(alice.getByRole('heading', { name: /^Bob Pebble,/ })).toBeVisible();
    const profileUrl = alice.url();
    await alice.getByRole('link', { name: 'Back to conversation' }).click();
    await expect(alice.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Still thinking about this reply');
    await alice.goBack();
    await alice.reload();
    await expect(alice.getByRole('button', { name: 'Like Bob Pebble' })).toHaveCount(0);
    await alice.getByRole('link', { name: 'Back to conversation' }).click();
    await expect(alice.getByRole('log').getByText('Hello from Alice')).toBeVisible();
    await alice.goBack();
    await expect(alice.getByRole('link', { name: 'Open conversation' })).toBeVisible();
    await alice.getByRole('button', { name: 'Report', exact: true }).click();
    await alice.getByLabel('Reason').fill('Synthetic report from the full profile.');
    await alice.getByRole('button', { name: 'Submit report' }).click();
    await expect(alice.getByText('Report submitted.')).toBeVisible();
    await alice.getByRole('button', { name: 'Block', exact: true }).click();
    await alice.getByRole('button', { name: 'Block Bob Pebble', exact: true }).click();

    for (const page of [alice, bob]) {
      await expect(page.getByText('No matches yet.')).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0);
      expect((await page.request.get(origin + '/api/matches/' + matchId + '/messages')).status()).toBe(404);
    }
    await alice.goto(profileUrl);
    await expect(alice.getByRole('alert')).toContainText('Profile not found');
    await expect(alice.getByRole('heading', { name: /^Bob Pebble,/ })).toHaveCount(0);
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

  const demo = grid.getByRole('article', { name: /^Milo,/ });
  await page.route('**/api/discovery/*', route => route.abort(), { times: 1 });
  await demo.getByRole('link', { name: 'View profile for Milo Murmur' }).click();
  await expect(page).toHaveURL(/#\/people\/[\w-]+$/);
  await expect(page.getByRole('alert')).toContainText('Unable to reach Quietly.');
  await page.getByRole('button', { name: 'Try again' }).click();
  const heading = page.getByRole('heading', { name: /^Milo Murmur,/ });
  const fullPhoto = page.locator('main img');
  await expect(heading).toBeVisible();
  await expect(fullPhoto).toHaveCSS('object-fit', 'contain');
  expect((await fullPhoto.boundingBox()).x + (await fullPhoto.boundingBox()).width)
    .toBeLessThan((await heading.boundingBox()).x);
  await page.reload();
  await expect(heading).toBeVisible();
  let discoveryOnDetail = 0;
  const countDiscovery = route => { discoveryOnDetail++; return route.continue(); };
  await page.route('**/api/discovery', countDiscovery);
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(page.getByRole('button', { name: 'Report', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Like Milo Murmur' })).toBeEnabled();
  expect(discoveryOnDetail).toBe(0);
  await page.unroute('**/api/discovery', countDiscovery);
  await page.goBack();
  await expect(grid).toBeVisible();

  await page.setViewportSize({ width: 320, height: 800 });
  await expect.poll(columns).toBe(2);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const view = demo.getByRole('button', { name: 'Quick view for Milo Murmur' });
  await view.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: /^Milo Murmur/ })).toBeVisible();
  await expect(dialog.getByText('My ideal weekend', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Auto-matches for testing')).toBeVisible();
  await expect(dialog.locator('img')).toHaveCSS('object-fit', 'contain');
  await expect.poll(() => dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(view).toBeFocused();

  await view.click();
  await dialog.getByRole('link', { name: 'Open full profile' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(heading).toBeVisible();
  await expect(fullPhoto).toBeVisible();
  const mobilePhoto = await fullPhoto.boundingBox();
  expect(mobilePhoto.y + mobilePhoto.height).toBeLessThan((await heading.boundingBox()).y);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole('link', { name: 'Back to Discover' }).click();
  await expect(grid).toBeVisible();
  await demo.getByRole('link', { name: 'View profile for Milo Murmur' }).click();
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
  await expect(page.getByRole('link', { name: 'View profile for Milo Murmur' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Quick view for Fern Fable' }).click();
  await dialog.getByRole('button', { name: 'Block', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'Block Fern Fable' }).click();
  await expect(page.getByText('Fern Fable was blocked.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'View profile for Fern Fable' })).toHaveCount(0);
});

test('discovery preloads, retries a slow failed page, and keeps pages and scroll on profile back', async ({ page, origin }) => {
  const seen = Promise.withResolvers();
  const release = Promise.withResolvers();
  let requests = 0;
  await page.route('**/api/discovery?cursor=*', async route => {
    if (++requests !== 1) return route.continue();
    seen.resolve();
    await release.promise;
    await route.fulfill({ status: 503 });
  });
  await signUp(page, origin, 'Page Finch', 'woman', ['Man']);
  const cards = page.getByRole('region', { name: 'Discover profiles' }).getByRole('article');
  await expect(cards).toHaveCount(24);
  const firstPage = await cards.evaluateAll(items => items.map(card => card.getAttribute('aria-labelledby')));
  const load = page.getByRole('button', { name: 'Load more' });
  await load.scrollIntoViewIfNeeded();
  await expect(page.getByText('Loading more profiles…')).toBeVisible();
  await seen.promise;
  release.resolve();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(cards).toHaveCount(24);
  expect(requests).toBe(1);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(cards).toHaveCount(48);
  expect(requests).toBe(2);
  const twoPages = await cards.evaluateAll(items => items.map(card => card.getAttribute('aria-labelledby')));
  expect(new Set(twoPages).size).toBe(48);
  expect(twoPages.slice(0, 24)).toEqual(firstPage);
  const target = cards.nth(28).getByRole('link', { name: /View profile for/ });
  await target.scrollIntoViewIfNeeded();
  const scroll = await page.evaluate(() => scrollY);
  const name = (await target.getAttribute('aria-label')).slice('View profile for '.length);
  await target.click();
  await expect(page.getByRole('button', { name: 'Like ' + name, exact: true })).toBeEnabled();
  await page.getByRole('link', { name: 'Back to Discover' }).click();
  await expect.poll(() => requests).toBe(3);
  await expect(page.getByText('Refreshing profiles…')).toHaveCount(0);
  await expect(cards).toHaveCount(48);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(scroll);
  await target.click();
  await expect(page.getByRole('button', { name: 'Like ' + name, exact: true })).toBeEnabled();
  await page.goBack();
  await expect.poll(() => requests).toBe(4);
  await expect(page.getByText('Refreshing profiles…')).toHaveCount(0);
  await expect(cards).toHaveCount(48);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(scroll);
});

test('optimistic likes are individually pending, roll back in order, and cannot redirect after leaving', async ({ page, origin }) => {
  await signUp(page, origin, 'Like Wren', 'woman', ['Man']);
  const cards = page.getByRole('region', { name: 'Discover profiles' }).getByRole('article');
  await expect(cards.first()).toBeVisible();
  const first = cards.getByRole('button', { name: 'Like Milo Murmur', exact: true });
  const second = cards.getByRole('button', { name: 'Like Otto Orbit', exact: true });
  const retryFirst = cards.getByRole('button', { name: 'Retry like Milo Murmur', exact: true });
  const release = Promise.withResolvers();
  const matched = Promise.withResolvers();
  let requests = 0;
  await page.route('**/api/likes/*', async route => {
    if (++requests === 1) {
      await release.promise;
      await route.fulfill({ status: 503 });
    } else {
      const response = await route.fetch();
      expect((await response.json()).match.other.name).toBe('Otto Orbit');
      await matched.promise;
      await route.fulfill({ response });
    }
  });
  await first.evaluate(button => { button.click(); button.click(); });
  const firstLiked = cards.getByRole('button', { name: 'Liked Milo Murmur', exact: true });
  const secondLiked = cards.getByRole('button', { name: 'Liked Otto Orbit', exact: true });
  await expect(firstLiked).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByText('Liking Milo Murmur…')).toBeAttached();
  await second.click();
  await expect(secondLiked).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => requests).toBe(2);
  release.resolve();
  await expect(page.getByRole('alert')).toContainText('Milo Murmur');
  await expect(cards.first().getByRole('button', { name: /^Retry like / })).toHaveAccessibleName('Retry like Milo Murmur');
  await page.getByRole('link', { name: 'You', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
  await page.getByRole('link', { name: 'Discover', exact: true }).click();
  await expect(retryFirst).toBeEnabled();
  matched.resolve();
  await expect(cards.getByRole('link', { name: 'Chat with Otto Orbit' })).toBeVisible();
  await expect(page).toHaveURL(/#\/discover$/);
  expect(requests).toBe(2);
});

test('pending discovery pages cannot cross a preferences reset or account switch', async ({ page, origin }) => {
  await page.addInitScript(() => { delete window.IntersectionObserver; });
  await signUp(page, origin, 'Reset Birch', 'woman', ['Man']);
  const cards = page.getByRole('region', { name: 'Discover profiles' }).getByRole('article');
  const load = page.getByRole('button', { name: 'Load more' });
  for (const change of ['preferences', 'account']) {
    const captured = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route('**/api/discovery?cursor=*', async route => {
      const response = await route.fetch();
      captured.resolve();
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await expect(cards).toHaveCount(24);
    await load.click();
    await captured.promise;
    await page.getByRole('link', { name: 'You', exact: true }).click();
    if (change === 'preferences') {
      await page.getByRole('checkbox', { name: 'Woman', exact: true }).check();
      await page.getByRole('checkbox', { name: 'Man', exact: true }).uncheck();
      await page.getByRole('button', { name: 'Save profile' }).click();
      await expect(page.getByText('Profile saved.')).toBeVisible();
      await page.getByRole('link', { name: 'Discover', exact: true }).click();
    } else {
      await page.getByRole('button', { name: 'Sign out' }).click();
      await expect(page.getByRole('heading', { name: 'Welcome back.' })).toBeVisible();
      await signUp(page, origin, 'New Cedar', 'other', ['Other'], false);
    }
    const loaded = change === 'preferences' ? cards : page.getByText('No more profiles.');
    if (change === 'preferences') await expect(loaded).toHaveCount(24);
    else await expect(loaded).toBeVisible();
    const stale = page.waitForResponse(response => response.url().includes('/api/discovery?cursor='));
    release.resolve();
    await (await stale).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (change === 'preferences') await expect(cards).toHaveCount(24);
    else {
      await expect(cards).toHaveCount(1);
      await expect(cards.getByRole('link', { name: 'View profile for Pippin Pause' })).toBeVisible();
    }
  }
});

test('quick view and full profile show pending likes and offer retry after a failure', async ({ page, origin }) => {
  await signUp(page, origin, 'Retry Larch', 'woman', ['Man']);
  for (const view of ['Quick view', 'View profile']) {
    const release = Promise.withResolvers();
    await page.route('**/api/likes/*', async route => {
      await release.promise;
      await route.abort();
    }, { times: 1 });
    await page.getByLabel(view + ' for Milo Murmur', { exact: true }).click();
    const surface = view === 'Quick view' ? page.getByRole('dialog') : page.getByRole('main');
    const button = surface.getByRole('button', { name: /^(?:Like|Retry like) Milo Murmur$/i });
    await button.click();
    const liked = surface.getByRole('button', { name: 'Liked Milo Murmur', exact: true });
    await expect(liked).toBeDisabled();
    await expect(liked).toHaveAttribute('aria-busy', 'true');
    await expect(surface.getByText('Liking Milo Murmur…')).toBeAttached();
    release.resolve();
    await expect(surface.getByRole('alert')).toContainText('Could not like Milo Murmur');
    await expect(button).toHaveAccessibleName('Retry like Milo Murmur');
    if (view === 'Quick view') {
      await surface.getByRole('button', { name: 'Close' }).click();
      await expect(page.getByRole('button', { name: 'Retry like Milo Murmur' })).toBeEnabled();
    } else {
      await button.click();
      await expect(page.getByRole('heading', { name: 'Milo Murmur', exact: true })).toBeVisible();
    }
  }
});

test('a discovery page captured before a like and a block keeps the saved like and hides the blocked profile', async ({ page, origin }) => {
  await page.addInitScript(() => { delete window.IntersectionObserver; });
  await signUp(page, origin, 'Filter Spruce', 'woman', ['Man']);
  const cards = page.getByRole('region', { name: 'Discover profiles' }).getByRole('article');
  await expect(cards).toHaveCount(24);
  const captured = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/discovery?cursor=*', async route => {
    const response = await route.fetch();
    captured.resolve((await response.json()).profiles.slice(0, 2));
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.getByRole('button', { name: 'Load more' }).click();
  const [liked, blocked] = await captured.promise;
  for (const person of [liked, blocked]) {
    await page.evaluate(id => { location.hash = '#/people/' + id; }, person.id);
    await expect(page.getByRole('heading', { name: new RegExp('^' + person.name + ',') })).toBeVisible();
    if (person === liked) {
      await like(page, person.name);
      await expect(page.getByRole('button', { name: 'Liked ' + liked.name, exact: true })).toBeEnabled();
    } else {
      await page.getByRole('button', { name: 'Block', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Block ' + blocked.name, exact: true }).click();
      await expect(page).toHaveURL(/#\/discover$/);
    }
  }
  const stale = page.waitForResponse(response => response.url().includes('/api/discovery?cursor='));
  release.resolve();
  await (await stale).finished();
  await expect(page.getByText('Refreshing profiles…')).toHaveCount(0);
  await expect(cards).toHaveCount(24);
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(cards).toHaveCount(48);
  await expect(page.getByRole('button', { name: 'Liked ' + liked.name, exact: true })).toBeEnabled();
  await expect(page.getByRole('link', { name: 'View profile for ' + blocked.name, exact: true })).toHaveCount(0);
  await page.route('**/api/likes/*', route => route.fulfill({ status: 404 }), { times: 1 });
  await like(page, 'Milo Murmur');
  await expect(page.getByRole('alert')).toContainText('Milo Murmur is no longer available');
  await expect(page.getByRole('link', { name: 'View profile for Milo Murmur' })).toHaveCount(0);
});

test('profile editing uploads and removes an image, and account deletion asks for confirmation', async ({ page, origin }) => {
  await signUp(page, origin, 'Sky Notebook', 'woman', ['Man']);
  await page.getByRole('link', { name: 'You' }).click();
  await expect(page.getByLabel('Ideal weekend')).toHaveValue('Read a book by the window.');
  await expect(page.getByLabel('Ideal weekend')).toBeVisible();
  await expect(page.getByLabel('Interests')).toBeVisible();
  await expect(page.getByLabel('Relationship intent')).toBeVisible();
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

test('Discover reentry retries a failed refresh and removes a remotely blocked profile', async ({ browser, page, origin }) => {
  const other = await browser.newPage();
  try {
    await signUp(other, origin, 'River Anchor', 'man', ['Woman']);
    await signUp(page, origin, 'Cove Anchor', 'woman', ['Man']);
    const card = page.getByRole('link', { name: 'View profile for River Anchor' });
    await expect(card).toBeVisible();
    await page.getByRole('link', { name: 'You', exact: true }).click();
    const { id } = await (await page.request.get(origin + '/api/auth/me')).json();
    expect((await other.request.post(origin + '/api/blocks/' + id, { headers: { Origin: origin } })).status()).toBe(204);

    let requests = 0;
    await page.route('**/api/discovery', route => {
      if (++requests === 1) return route.fulfill({ status: 503 });
      return route.continue();
    });
    await page.getByRole('link', { name: 'Discover', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Quietly could not complete');
    await expect(card).toBeVisible();
    expect(requests).toBe(1);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(requests).toBe(2);
  } finally {
    await other.close();
  }
});

test('Quick view checks authorization even while Discover still shows a cached card', async ({ browser, page, origin }) => {
  const other = await browser.newPage();
  try {
    await signUp(other, origin, 'Linden Lock', 'man', ['Woman']);
    await signUp(page, origin, 'Rowan Lock', 'woman', ['Man']);
    const quick = page.getByRole('button', { name: 'Quick view for Linden Lock' });
    await expect(quick).toBeVisible();
    expect((await other.request.delete(origin + '/api/account', { headers: { Origin: origin } })).status()).toBe(204);
    await quick.click();
    await expect(page.getByRole('alert')).toContainText('Linden Lock is no longer available.');
    await expect(quick).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally {
    await other.close();
  }
});

test('fresh profile detail reconciles a committed like with a lost response', async ({ browser, page, origin }) => {
  const other = await browser.newPage();
  try {
    await signUp(other, origin, 'Reed Harbor', 'man', ['Woman']);
    await signUp(page, origin, 'Lark Harbor', 'woman', ['Man']);
    await page.route('**/api/likes/*', async route => {
      expect((await route.fetch()).status()).toBe(200);
      await route.abort();
    }, { times: 1 });
    await like(page, 'Reed Harbor');
    await expect(page.getByRole('alert')).toContainText('Could not like Reed Harbor');
    await page.getByRole('link', { name: 'View profile for Reed Harbor' }).click();
    await expect(page.getByRole('button', { name: 'Liked Reed Harbor', exact: true })).toBeEnabled();
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally {
    await other.close();
  }
});

test('Discover restores a profile that becomes eligible again after a like returns 404', async ({ browser, page, origin }) => {
  const other = await browser.newPage();
  try {
    await signUp(other, origin, 'Alder Bend', 'man', ['Woman']);
    await signUp(page, origin, 'Aspen Bend', 'woman', ['Man']);
    const candidate = page.getByRole('button', { name: 'Like Alder Bend', exact: true });
    await expect(candidate).toBeVisible();
    const setPreferences = preferredGenders =>
      other.request.patch(origin + '/api/profile', { headers: { Origin: origin }, data: { preferredGenders } });
    expect((await setPreferences(['man'])).status()).toBe(200);
    await candidate.click();
    await expect(page.getByRole('alert')).toContainText('Alder Bend is no longer available.');
    await expect(candidate).toHaveCount(0);
    await page.getByRole('link', { name: 'You', exact: true }).click();
    expect((await setPreferences(['woman'])).status()).toBe(200);
    await page.getByRole('link', { name: 'Discover', exact: true }).click();
    await expect(candidate).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally {
    await other.close();
  }
});

test('a delayed like response cannot reopen a match unseen before the other person unmatched', async ({ browser, page, origin }) => {
  const other = await browser.newPage();
  try {
    await page.routeWebSocket('**/socket.io/**', route => route.close({ code: 4001 }));
    await signUp(other, origin, 'Vale Grove', 'man', ['Woman']);
    await signUp(page, origin, 'Fern Grove', 'woman', ['Man']);
    await other.reload();
    await like(other, 'Fern Grove');
    await expect(other.getByRole('button', { name: 'Liked Fern Grove', exact: true })).toBeEnabled();
    await expect(other.getByRole('button', { name: 'Liked Fern Grove', exact: true })).not.toHaveAttribute('aria-busy', 'true');

    const created = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route('**/api/likes/*', async route => {
      const response = await route.fetch();
      created.resolve((await response.json()).match);
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await like(page, 'Vale Grove');
    const match = await created.promise;
    expect(match.other.name).toBe('Vale Grove');
    expect((await other.request.delete(origin + '/api/matches/' + match.id, { headers: { Origin: origin } })).status()).toBe(204);

    const delayed = page.waitForResponse(response => response.url().includes('/api/likes/'));
    release.resolve();
    await (await delayed).finished();
    await expect(page.getByText('Liking Vale Grove…')).toHaveCount(0);
    await expect(page).toHaveURL(/#\/discover$/);
    await expect(page.getByRole('link', { name: 'View profile for Vale Grove' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Matches', exact: true }).click();
    await expect(page.getByText('No matches yet.')).toBeVisible();
  } finally {
    await other.close();
  }
});

test('a grid like cannot close a Quick view opened while the like was pending', async ({ page, origin }) => {
  await signUp(page, origin, 'Nettle Bank', 'woman', ['Man']);
  const release = Promise.withResolvers();
  await page.route('**/api/likes/*', async route => {
    const response = await route.fetch();
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await like(page, 'Milo Murmur');
  await expect(page.getByRole('button', { name: 'Liked Milo Murmur', exact: true })).toHaveAttribute('aria-busy', 'true');
  await page.getByRole('button', { name: 'Quick view for Otto Orbit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: /^Otto Orbit,/ })).toBeVisible();
  const delayed = page.waitForResponse(response => response.url().includes('/api/likes/'));
  release.resolve();
  await (await delayed).finished();
  await expect(page.locator('a[aria-label="Chat with Milo Murmur"]')).toBeAttached();
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/#\/discover$/);
});

test('an unlike racing reciprocation keeps the conversation and changes the card to Chat', async ({ browser, page, origin }) => {
  const other = await browser.newPage();
  try {
    await page.routeWebSocket('**/socket.io/**', route => route.close({ code: 4001 }));
    await signUp(other, origin, 'Ember Shoal', 'man', ['Woman']);
    await signUp(page, origin, 'Sable Shoal', 'woman', ['Man']);
    await other.reload();
    await like(page, 'Ember Shoal');
    const liked = page.getByRole('button', { name: 'Liked Ember Shoal', exact: true });
    await expect(liked).toBeEnabled();
    const { width, height } = await liked.boundingBox();
    const sent = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route('**/api/likes/*', async route => {
      expect(route.request().method()).toBe('DELETE');
      sent.resolve();
      await release.promise;
      await route.continue();
    }, { times: 1 });

    await liked.click();
    await sent.promise;
    await expect(page.getByRole('button', { name: 'Like Ember Shoal', exact: true })).toHaveAttribute('aria-busy', 'true');
    await like(other, 'Sable Shoal');
    await expect(other.getByRole('log')).toBeVisible();
    await send(other, 'Still your match');
    release.resolve();

    await expect(page).toHaveURL(/#\/discover$/);
    const chat = page.getByRole('link', { name: 'Chat with Ember Shoal' });
    await expect(chat).toBeVisible();
    expect(await chat.boundingBox()).toMatchObject({ width, height });
    await page.getByRole('button', { name: 'Quick view for Ember Shoal' }).click();
    await page.getByRole('dialog').getByRole('link', { name: 'Chat with Ember Shoal' }).click();
    await expect(page.getByRole('log').getByText('Still your match')).toBeVisible();
  } finally {
    await other.close();
  }
});
