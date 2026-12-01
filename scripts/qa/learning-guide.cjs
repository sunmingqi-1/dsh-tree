const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

async function main() {
  fs.mkdirSync(path.dirname(process.env.DSH_QA_READ_FIXTURE), { recursive: true })
  fs.writeFileSync(process.env.DSH_QA_READ_FIXTURE, 'study guide read fixture\n')
  const browser = await chromium.launch({
    executablePath: process.env.DSH_QA_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  })
  try {
    const page = await browser.newPage()
    await page.goto(fs.readFileSync(process.env.DSH_QA_LOG, 'utf8').match(/http:\/\/\S+/)[0])
    await page.keyboard.press('Escape')
    const requests = () => {
      const file = path.join(process.env.DSH_QA_OUTPUT, 'guide-requests.jsonl')
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
    }
    for (const tree of [false, true]) {
      await page.getByText('新会话', { exact: true }).first().click()
      if (tree) await page.getByRole('button', { name: '以学习画布开始', exact: true }).click()
      const input = page.locator('[data-composer-input][contenteditable=true]').first()
      await input.fill(tree ? 'QA_GUIDE_TREE 工具流式验收 QA_LAYOUT_SCALE' : 'QA_GUIDE_PLAIN QA_LAYOUT_SCALE')
      await input.press('Enter')
      await page.getByText(/第三段是最终结果/).first().waitFor()
      const calls = requests().filter(call => call.tree === tree)
      if (tree) {
        assert.ok(calls.length >= 2)
        assert.match(calls[0].system, /QA_GUIDE_V1 \{\{literal\}\}/)
        assert.match(calls[1].system, /QA_GUIDE_V2 \{\{literal\}\}/)
        assert.doesNotMatch(calls[1].system, /QA_GUIDE_V1/)
      } else {
        assert.ok(calls.length)
        assert.ok(calls.every(call => !call.system.includes('QA_GUIDE_V')))
      }
    }
    console.log('普通会话隔离，学习卡片首步和工具后续步分别收到两版指南。')
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
