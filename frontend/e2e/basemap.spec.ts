import { expect, test } from '@playwright/test'
import { mockBackend } from './support.ts'

test('missing map tiles trigger retry, backup and manual recovery without losing the trip', async ({ page }) => {
  test.setTimeout(75000)
  const mocks = await mockBackend(page)
  let attempts = 0
  let restored = false
  const style = {
    version: 8,
    sources: { streets: { type: 'raster', tiles: ['http://tiles.test/{z}/{x}/{y}.png'], tileSize: 256 } },
    layers: [{ id: 'roads', type: 'raster', source: 'streets' }],
  }
  await page.route('http://tiles.test/**', (route) => {
    if (route.request().url().endsWith('style.json')) {
      attempts++
      return route.fulfill({ json: style })
    }
    return restored ? tile(route) : route.abort('failed')
  })
  await page.route('https://tile.openstreetmap.org/**', tile)
  await page.goto('/')
  await page.getByRole('button', { name: /Try an example/ }).click()
  await expect(page.getByTestId('checkpoint-marker').first()).toBeVisible({ timeout: 20000 })
  await expect(page.getByText('Backup map active')).toBeVisible({ timeout: 25000 })
  expect(attempts).toBe(2)
  await expect(page.getByTestId('checkpoint-marker').first()).toBeVisible()
  restored = true
  await page.getByRole('button', { name: 'Reload map' }).click()
  await expect(page.getByText('Backup map active')).toBeHidden()
  await expect.poll(() => attempts).toBe(3)
  await expect(page.getByTestId('checkpoint-marker').first()).toBeVisible()
  expect(mocks.apiCalls.filter((r) => r.url().endsWith('/api/analyze'))).toHaveLength(1)
})

function tile(route: import('@playwright/test').Route) {
  return route.fulfill({
    contentType: 'image/png',
    body: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAIAQMAAAD+wSzIAAAAA1BMVEUAAP+KeNJXAAAAC0lEQVQI12NgQAUAABAAAaHFIcEAAAAASUVORK5CYII=',
      'base64',
    ),
  })
}

test('a double outage stops retrying and keeps the trip available', async ({ page }) => {
  test.setTimeout(60000)
  await mockBackend(page)
  let attempts = 0
  await page.route('http://tiles.test/style.json', (route) => {
    attempts++
    return route.abort('failed')
  })
  await page.route('https://tile.openstreetmap.org/**', (route) => route.abort('failed'))
  await page.goto('/')
  await page.getByRole('button', { name: /Try an example/ }).click()
  await expect(page.getByText('Map unavailable')).toBeVisible({ timeout: 40000 })
  await expect(page.getByRole('button', { name: 'Reload map' })).toBeVisible()
  await expect(page.getByTestId('route-card-r2')).toBeVisible()
  expect(attempts).toBe(2)
})
