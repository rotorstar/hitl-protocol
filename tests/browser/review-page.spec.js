/** The review page in a real browser: every review type, keyboard only, with accessibility checks. */
import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect, test as base } from '@playwright/test'

const test = base.extend({
  agent: async ({ playwright, baseURL }, use, info) => {
    const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${info.config.metadata.agentKey}` } })
    await use({
      create: async (type) => (await (await api.post(`/api/demo?type=${type}`)).json()).hitl,
      poll: async (hitl) => (await api.get(hitl.poll_url)).json(),
    })
    await api.dispose()
  },
  /** Fails on console errors (including CSP violations) and on requests to other hosts. */
  page: async ({ page, baseURL }, use) => {
    const problems = []
    page.on('console', (message) => { if (message.type() === 'error' && !/\/(favicon\.ico|respond)$/.test(message.location().url)) problems.push(message.text()) })
    page.on('pageerror', (error) => problems.push(String(error)))
    page.on('request', (request) => { if (!request.url().startsWith(baseURL)) problems.push(`external request: ${request.url()}`) })
    await use(page)
    expect(problems).toEqual([])
  },
})

async function expectAccessible(page) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  expect(violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ html }) => html).join(' | ')}`)).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'horizontal overflow').toBeLessThanOrEqual(0)
}
/** Moves with Tab until the element has focus, as a keyboard user does. */
async function tabTo(page, locator) {
  for (let i = 0; i < 40; i++) {
    if (await locator.evaluate((node) => node === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  throw new Error(`Not reachable by keyboard: ${locator}`)
}
async function press(page, name, key = 'Enter') {
  await tabTo(page, page.getByRole('button', { name }))
  await page.keyboard.press(key)
}
async function open(page, hitl) {
  await page.goto(hitl.review_url)
  await expect(page).toHaveURL(new RegExp(`/review/${hitl.case_id}$`))
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(hitl.prompt)
  await expectAccessible(page)
}
async function expectSent(page, agent, hitl, result) {
  await expect(page.getByText('Your decision was sent')).toBeVisible()
  await expectAccessible(page)
  expect(await agent.poll(hitl)).toMatchObject({ status: 'completed', result })
}

test('approval: request changes with feedback in one step', async ({ page, agent }) => {
  const hitl = await agent.create('approval')
  await open(page, hitl)
  await tabTo(page, page.getByLabel('Feedback'))
  await page.keyboard.type('Add a rollback test')
  await press(page, 'Request changes')
  await expectSent(page, agent, hitl, { action: 'edit', data: { feedback: 'Add a rollback test' } })
})

test('selection: explains a missing choice, then sends the chosen items', async ({ page, agent }) => {
  const hitl = await agent.create('selection')
  await open(page, hitl)
  await press(page, 'Send selection')
  await expect(page.getByRole('alert')).toHaveText('Choose at least one option.')
  await expect(page.getByRole('checkbox').first()).toBeFocused()
  await page.keyboard.press('Space')
  await press(page, 'Send selection (1)')
  await expectSent(page, agent, hitl, { action: 'select', data: { selected: ['job_001'] } })
})

test('confirmation: stopping is as easy as confirming', async ({ page, agent }) => {
  const hitl = await agent.create('confirmation')
  await open(page, hitl)
  await press(page, 'Do not proceed')
  await expectSent(page, agent, hitl, { action: 'cancel', data: {} })
})

test('escalation: sends only changed settings', async ({ page, agent }) => {
  const hitl = await agent.create('escalation')
  await open(page, hitl)
  await page.getByLabel('Memory').fill('4GB')
  await press(page, 'Try again')
  await expectSent(page, agent, hitl, { action: 'retry', data: { modified_params: { memory: '4GB' } } })
})

test('input: errors beside the field, masked value and a conditional field', async ({ page, agent }) => {
  const hitl = await agent.create('input')
  await open(page, hitl)
  const salary = page.getByLabel('Salary expectation')
  await press(page, 'Send answers')
  await expect(salary).toBeFocused()
  await expect(salary).toHaveAttribute('aria-invalid', 'true')
  await expectAccessible(page)
  await expect(salary).toHaveCSS('-webkit-text-security', 'disc')
  await page.keyboard.type('65000')
  await page.getByLabel('Earliest start date').fill('2027-02-01')
  const note = page.getByLabel('What should the employer know about your visa?')
  await expect(note).toBeHidden()
  await page.getByLabel('Work authorization').selectOption('visa_required')
  await note.fill('Permit runs until June')
  await page.getByLabel('Work authorization').selectOption('citizen')
  await expect(note).toBeHidden()
  await press(page, 'Send answers')
  await expectSent(page, agent, hitl, { action: 'submit', data: { salary_expectation: 65000, start_date: '2027-02-01', work_auth: 'citizen' } })
})

test('escalation: keeps the type of a setting and leaves the others alone', async ({ page }) => {
  const params = { retries: 3, verbose: true, region: '', script: 'a\nb', limits: { cpu: 2 } }
  const sent = await openWith(page, { type: 'escalation', context: { params } })
  await expect(page.getByText('{"cpu":2}')).toBeVisible()
  const [box, text] = await Promise.all([page.getByLabel('Verbose'), page.getByText('Verbose')].map((part) => part.boundingBox()))
  expect(text.x - box.x - box.width, 'space between checkbox and text').toBeGreaterThanOrEqual(8)
  await page.getByLabel('Verbose').uncheck()
  await page.getByLabel('Retries').fill('5')
  await press(page, 'Try again')
  await expect.poll(() => sent).toEqual([{ action: 'retry', data: { modified_params: { retries: 5, verbose: false } } }])
})

test('confirmation: shows any kind of item', async ({ page }) => {
  const sent = await openWith(page, { type: 'confirmation', context: { items: [{ id: 'a', label: 'First' }, 'Second', 3, null] } })
  await expect(page.getByRole('listitem')).toHaveText(['First', 'Second', '3', 'null'])
  await press(page, 'Confirm')
  await expect.poll(() => sent).toEqual([{ action: 'confirm', data: { confirmed_items: ['a', 'Second', 3, null] } }])
})

/** The page alone, with data the demo samples do not contain. */
async function openWith(page, data, answer = { status: 200, json: {} }) {
  const url = '/review/fixture'
  const template = await readFile(new URL('../../templates/review.html', import.meta.url), 'utf8')
  const review = { status: 'opened', prompt: 'Fixture', expires_at: '2099-01-01T00:00:00Z', respond_url: `${url}/respond`, ...data }
  await page.route(`**${url}`, (route) => route.fulfill({ contentType: 'text/html', body: template.replace('{{hitl_data_json}}', () => JSON.stringify(review).replaceAll('<', '\\u003c')) }))
  const sent = []
  await page.route(`**${url}/respond`, (route) => { sent.push(route.request().postDataJSON()); return answer === 'offline' ? route.abort() : route.fulfill(answer) })
  await page.goto(url)
  return sent
}

test('multi-step input: conditions across steps, summary and back', async ({ page }) => {
  const sent = await openWith(page, { type: 'input', context: { form: { steps: [
    { title: 'Person', fields: [
      { key: 'age', label: 'Age', type: 'number', required: true },
      { key: 'topics', label: 'Topics', type: 'multiselect', required: true, options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }] },
      { key: 'code', label: 'Code', type: 'text', required: true, sensitive: true, validation: { pattern: '\\d{3}' } },
    ] },
    { title: 'Details', fields: [
      { key: 'news', label: 'Send me news', type: 'boolean' },
      { key: 'license', label: 'Driving license', type: 'text', conditional: { field: 'age', operator: 'gt', value: 17 } },
    ] },
    { title: 'Check your answers', fields: [] },
  ] } } })
  await expect(page.getByText('Step 1 of 3')).toBeVisible()
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByText('Choose at least one option.')).toBeVisible()
  await page.getByLabel('Age').fill('17')
  await page.getByLabel('Beta').check()
  await page.getByLabel('Code').fill('ab')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByText('Use the requested format.')).toBeVisible()
  await page.getByLabel('Code').fill('123')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Details' })).toBeFocused()
  await expect(page.getByLabel('Driving license')).toBeHidden()
  await page.getByRole('button', { name: 'Back' }).click()
  await page.getByLabel('Age').fill('18')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('Driving license').fill('B')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.locator('dl')).toHaveText(/Age18.*Beta.*••••••.*No.*B/)
  await expectAccessible(page)
  await page.getByRole('button', { name: 'Send answers' }).click()
  await expect.poll(() => sent).toEqual([{ action: 'submit', data: { age: 18, topics: ['b'], code: '123', news: false, license: 'B' } }])
})

test('keeps the answers and says what to do when sending fails', async ({ page }) => {
  await openWith(page, { type: 'approval', context: { artifact: { title: '<img src=x onerror=alert(1)>', content: '</script><b>text</b>' } } }, { status: 400, json: { message: 'Check the submitted value: feedback.' } })
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('<img src=x onerror=alert(1)>')
  await page.getByLabel('Feedback').fill('Keep me')
  await page.getByRole('button', { name: 'Reject' }).click()
  await expect(page.getByRole('alert')).toHaveText('Check the submitted value: feedback.')
  await expect(page.getByLabel('Feedback')).toHaveValue('Keep me')
  await expect(page.getByRole('button', { name: 'Reject' })).toBeEnabled()
})

for (const [status, text] of [['expired', 'has passed'], ['cancelled', 'withdrawn'], ['unavailable', 'not valid']]) {
  test(`shows a clear page when the review is ${status}`, async ({ page }) => {
    await openWith(page, { status, message: 'This review link is not valid.' })
    await expect(page.locator('#state')).toContainText(text)
    await expect(page.getByRole('button')).toHaveCount(0)
    await expectAccessible(page)
  })
}
