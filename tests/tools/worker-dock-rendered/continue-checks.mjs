// Continue on unexpectedly stopped and failed workers: shown only where it can run, sent once, and
// the row leaves its failure once the host accepts the follow-up.
import { events, rows } from './fixture-session.mjs'

const COMMAND_FIXTURE = 'native-chat/tools/tasks/dock/WorkerDockCommandGroup'

export async function runContinueChecks({ check, scene, assert, shot }) {
  await check(
    'an unexpected stop offers Continue; a double press sends it once and the row runs',
    () =>
      scene('unexpectedOpen720', {}, async (page) => {
        const row = page.locator('[data-worker-dock-row="dock:0"]')
        const button = row.locator('[data-worker-dock-continue="dock:0"]')
        assert((await button.count()) === 1, 'unexpected stop has no Continue')
        await row.hover()
        await page.waitForTimeout(100)
        await button.click()
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-worker-dock-continue="dock:0"]')
              ?.getAttribute('aria-disabled') === 'true'
        )
        await button.click({ force: true })
        await page.waitForTimeout(500)
        const sent = (await events(page)).filter((event) => event.action === 'continue')
        assert(
          sent.length === 1 && sent[0].id === 'dock:0',
          `continue events ${JSON.stringify(sent)}`
        )
        const after = await rows(page)
        assert(
          after.find((item) => item.id === 'dock:0')?.state === 'running',
          `continued row is ${after.find((item) => item.id === 'dock:0')?.state}`
        )
        assert(
          (await row.locator('[data-worker-dock-continue]').count()) === 0,
          'Continue stayed on a running row'
        )
        assert(
          after.find((item) => item.id === 'dock:1')?.state === 'unexpected',
          'another failure changed'
        )
      })
  )

  await check('each failed item in the list continues its own worker, by pointer or keyboard', () =>
    scene('twentyOpen720', {}, async (page) => {
      const continues = page.locator('[data-worker-dock-continue]')
      assert((await continues.count()) === 3, `${await continues.count()} Continue buttons`)
      const row = page.locator('[data-worker-dock-row="dock:2"]')
      await row.hover()
      await row.locator('[data-worker-dock-continue="dock:2"]').click()
      await page.waitForTimeout(450)
      const sent = (await events(page)).filter((event) => event.action === 'continue')
      assert(
        sent.length === 1 && sent[0].id === 'dock:2',
        `continue events ${JSON.stringify(sent)}`
      )
      const after = await rows(page)
      assert(after.find((item) => item.id === 'dock:2')?.state === 'running', 'row not continued')
      assert(
        after.find((item) => item.id === 'dock:0')?.state === 'failed',
        'another failure changed'
      )
      await page.locator('[data-worker-dock-row="dock:0"] [data-worker-dock-open]').focus()
      await page.keyboard.press('Tab')
      const focused = await page.evaluate(() => ({
        continue: document.activeElement?.getAttribute('data-worker-dock-continue'),
        tag: document.activeElement?.tagName
      }))
      assert(focused.continue === 'dock:0', `Tab focused ${JSON.stringify(focused)}`)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(450)
      const keys = (await events(page)).filter((event) => event.action === 'continue')
      assert(
        keys.length === 2 && keys[1].id === 'dock:0',
        `keyboard continue events ${JSON.stringify(keys)}`
      )
      assert(
        (await rows(page)).find((item) => item.id === 'dock:0')?.state === 'running',
        'keyboard Continue did not update the row'
      )
    })
  )

  await check('failed rows with no reopenable dispatch and remote workers show no Continue', () =>
    scene('remoteOpen720', {}, async (page) => {
      assert((await page.locator('[data-worker-dock-continue]').count()) === 0, 'remote Continue')
      const label = await page
        .locator('[data-worker-dock-row="dock:0"] [data-worker-dock-open]')
        .getAttribute('aria-label')
      assert(
        /Continue, stop or clear this from the computer it runs on|请在运行它的计算机上继续、停止或清除/.test(
          label ?? ''
        ),
        `remote row label "${label}"`
      )
    })
  )

  await check('a failed command row shows Clear but no Continue', () =>
    scene('mixedFailedCommandOpen', { fixture: COMMAND_FIXTURE, width: 420 }, async (page) => {
      const failed = page.locator('[data-worker-dock-row="fixture-worker:9"]')
      assert((await failed.count()) === 1, 'failed command row missing')
      assert(
        (await failed.locator('[data-worker-dock-continue]').count()) === 0,
        'command Continue'
      )
      assert(
        (await failed.locator('[data-worker-dock-action]').count()) === 1,
        'command Clear missing'
      )
      await failed.hover()
      await page.waitForTimeout(100)
      await shot(page, 'failed-command-row')
    })
  )

  await check('the inline failed-row detail offers Continue beside Clear', () =>
    scene('failedOpenToast720', {}, async (page) => {
      const detail = page.locator('[data-worker-dock-row-detail]')
      assert((await detail.count()) === 1, 'inline detail not open')
      const button = detail.locator('[data-worker-dock-detail-continue="dock:0"]')
      assert((await button.count()) === 1, 'inline Continue missing')
      assert(
        (await detail
          .getByRole('button')
          .filter({ hasText: /^(Clear|清除)$/ })
          .count()) === 1,
        'inline Clear missing'
      )
      await button.click()
      await page.waitForTimeout(450)
      const sent = (await events(page)).filter((event) => event.action === 'continue')
      assert(
        sent.length === 1 && sent[0].id === 'dock:0',
        `inline continue events ${JSON.stringify(sent)}`
      )
    })
  )
}
