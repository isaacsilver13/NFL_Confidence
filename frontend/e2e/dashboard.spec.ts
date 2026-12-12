import { type Page } from '@playwright/test'
import { expect, expectComfortableTapTarget, expectNoHorizontalOverflow, test } from './fixtures'

async function openSection(page: Page, namePrefix: string) {
  const header = page.getByRole('button', { name: new RegExp(`^${namePrefix}`) })
  if ((await header.getAttribute('aria-expanded')) !== 'true') {
    await header.click()
  }
  await expect(header).toHaveAttribute('aria-expanded', 'true')
  return header
}

test.describe('dashboard sections (mobile)', () => {
  test.beforeEach(async ({ authedPage }) => {
    await authedPage.goto('/')
  })

  for (const namePrefix of [
    'Weekly Game Breakdown',
    'Weekly Leaderboard',
    'Season Standings',
    'My Picks',
  ]) {
    test(`${namePrefix} section opens without horizontal overflow`, async ({ authedPage }) => {
      await openSection(authedPage, namePrefix)
      await expectNoHorizontalOverflow(authedPage)
    })
  }

  test('Members page opens without horizontal overflow', async ({ authedPage }) => {
    await authedPage.getByRole('link', { name: 'Members' }).click()
    await expectNoHorizontalOverflow(authedPage)
  })

  test('pick and confidence buttons are comfortable tap targets', async ({ authedPage }) => {
    await authedPage.getByRole('link', { name: 'Picks', exact: true }).click()

    const pickButtons = authedPage
      .getByRole('group', { name: /^Winner for/ })
      .first()
      .getByRole('button')
    // Confidence values stay hidden until the card's Points button opens its chooser.
    const pointsButton = authedPage.locator('[aria-controls^="confidence-"]').first()
    expectComfortableTapTarget(await pointsButton.boundingBox())
    await pointsButton.click()
    const confidenceButtons = authedPage
      .getByRole('group', { name: /^Confidence for/ })
      .first()
      .getByRole('button')

    for (const group of [pickButtons, confidenceButtons]) {
      await expect(group.first()).toBeVisible()
      const count = await group.count()
      expect(count).toBeGreaterThan(0)
      for (let index = 0; index < count; index += 1) {
        expectComfortableTapTarget(await group.nth(index).boundingBox())
      }
    }
  })

  // Phones: the card summary scrolls away with the page. md (768px) and up: it sticks beside the games.
  test('picks progress starts below navigation; scrolls away on phones, sticks on wide screens', async ({
    authedPage,
  }) => {
    await authedPage.getByRole('link', { name: 'Picks', exact: true }).click()

    const header = authedPage.locator('header').first()
    const progressBar = authedPage.getByRole('progressbar', { name: 'Games picked' })
    await expect(progressBar).toBeVisible()

    const headerBox = await header.boundingBox()
    const progressBox = await progressBar.boundingBox()
    expect(headerBox).not.toBeNull()
    expect(progressBox).not.toBeNull()
    expect(progressBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 1)
    await authedPage.mouse.wheel(0, 400)
    if ((authedPage.viewportSize()?.width ?? 0) >= 768) {
      await expect
        .poll(async () => (await progressBar.boundingBox())?.y)
        .toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 1)
      await expect(progressBar).toBeInViewport()
    } else {
      await expect.poll(async () => (await progressBar.boundingBox())?.y).toBeLessThan(0)
    }
    await expect(header).toBeInViewport()
  })

  test('accordion headers are comfortable tap targets', async ({ authedPage }) => {
    for (const namePrefix of [
      'Weekly Game Breakdown',
      'Weekly Leaderboard',
      'Season Standings',
      'My Picks',
    ]) {
      const header = authedPage.getByRole('button', { name: new RegExp(`^${namePrefix}`) })
      expectComfortableTapTarget(await header.boundingBox())
    }
  })
})
