const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

async function run() {
  const browser = await chromium.launch({ executablePath: process.env.DSH_QA_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' })
  try {
    const page = await browser.newPage({ viewport: { width: 1800, height: 1100 } })
    const log = fs.readFileSync(process.env.DSH_QA_LOG, 'utf8')
    await page.goto(log.match(/http:\/\/\S+/)[0])
    await page.keyboard.press('Escape')
    await page.getByText('新会话', { exact: true }).first().click()
    await page.getByRole('button', { name: '以学习画布开始' }).click()

    const input = '[data-composer-input][contenteditable=true]'
    const active = page.locator('.st-card.active')
    const question = text => active.locator('.st-question').getByText(text, { exact: true })
    const answer = card => card.getByText(/第三段是最终结果/)
    const send = async (editor, text) => {
      await editor.fill(text)
      await editor.press('Enter')
      await question(text).waitFor()
    }
    const select = async text => {
      await page.locator('.st-tree-title').and(page.getByTitle(text, { exact: true })).click()
      await question(text).waitFor()
    }
    const root = 'QA_RETRY_ROOT'
    const failed = 'QA_RETRY_FAILURE'
    const sibling = 'QA_RETRY_SIBLING'
    await send(page.locator(input).first(), root)
    await send(active.locator(input), failed)
    await active.getByText('本轮运行失败', { exact: true }).waitFor()
    const retry = active.getByRole('button', { name: '重试', exact: true })
    await retry.waitFor({ timeout: 5000 })
    const id = await active.locator('..').getAttribute('data-id')

    await select(root)
    await send(active.locator(input), sibling)
    await answer(active).waitFor()
    await active.locator(input).waitFor()
    await select(failed)
    const draft = '重试后还要继续追问'
    await active.locator(input).fill(draft)

    const attempt = retry.click()
    await active.getByRole('button', { name: '停止当前回答' }).waitFor()
    await attempt
    await retry.waitFor()
    await active.getByText('本轮运行失败', { exact: true }).waitFor()
    assert.equal(await active.getByText('本轮运行失败', { exact: true }).count(), 1)

    fs.writeFileSync(path.join(process.env.DSH_QA_OUTPUT, 'retry-ready'), '')
    await retry.click()
    await answer(active).waitFor()
    await active.locator(input).waitFor()
    assert.equal(await active.locator(input).innerText(), draft)
    assert.equal(await retry.count(), 0)
    assert.equal(await active.getByText(/^(本轮运行失败|处理失败)$/).count(), 0)
    assert.equal(await active.locator('..').getAttribute('data-id'), id)
    assert.equal(await page.locator('.st-card').count(), 3)

    const requests = fs.readFileSync(path.join(process.env.DSH_QA_OUTPUT, 'native-requests.jsonl'), 'utf8').trim().split('\n')
    const retried = requests.at(-1)
    assert.equal(retried.split(failed).length - 1, 1)
    assert.ok(retried.includes(root) && !retried.includes(sibling))
    await page.reload()
    await select(failed)
    await answer(active).waitFor()
    assert.equal(await retry.count(), 0)
    console.log('失败卡片可在同一节点反复重试，保留草稿并沿原分支读取历史，刷新后恢复最终回复。')
  } finally {
    await browser.close()
  }
}

run().catch(error => { console.error(error.stack.replace(/http\S+/g, '[url]')); process.exitCode = 1 })
