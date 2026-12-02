const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

async function main() {
  const browser = await chromium.launch({
    executablePath: process.env.DSH_QA_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  })
  const page = await browser.newPage({ viewport: { width: 1800, height: 1100 } })
  const failures = []
  page.on('pageerror', error => failures.push(error.message))
  const root = '我想系统了解 Cordis 的插件是怎样协作的 QA_LAYOUT_SCALE ' + Date.now()
  const child = '可以详细说说插件热更新是如何实现的吗？'
  const grandchild = '还是不太明白，能举个实际的例子吗？'
  const row = question => page.locator('.st-tree-title').and(page.getByTitle(question, { exact: true }))
  const sidebarTitle = async (question, title) => {
    await row(question).and(page.getByRole('button', { name: title, exact: true })).waitFor()
  }
  const headerTitle = title => page.locator('.st-bar strong').and(page.getByText(title, { exact: true })).waitFor()
  const active = page.locator('.st-card.active')
  async function submit(input, question) {
    await input.fill(question)
    await input.press('Enter')
    await active.locator('.st-question').and(page.getByText(question, { exact: true })).waitFor()
    await active.locator('[data-composer-input][contenteditable=true]').waitFor()
  }
  const trace = path.join(process.env.DSH_QA_OUTPUT, 'title-requests.jsonl')
  const requests = () => fs.readFileSync(trace, 'utf8').trim().split('\n')
  try {
    await page.goto(fs.readFileSync(process.env.DSH_QA_LOG, 'utf8').match(/http:\/\/\S+/)[0])
    await page.keyboard.press('Escape')
    await page.getByText('新会话', { exact: true }).first().click()
    await page.getByRole('button', { name: '以学习画布开始', exact: true }).click()
    await submit(page.locator('[data-composer-input][contenteditable=true]').first(), root)
    await sidebarTitle(root, 'Cordis 插件机制')
    await headerTitle('Cordis 插件机制')
    const input = active.locator('[data-composer-input][contenteditable=true]')
    await submit(input, child)
    await sidebarTitle(child, '插件热更新原理')
    await submit(input, grandchild)
    await sidebarTitle(grandchild, '插件热更新实例')
    await headerTitle('Cordis 插件机制')
    assert.ok(requests().some(line => line.includes(grandchild) && line.includes('插件热更新')),
      '含糊的追问需要把父节点主题一并发送给标题模型')
    await page.getByLabel('学习树操作', { exact: true }).click()
    await page.getByRole('button', { name: '重命名学习树', exact: true }).click()
    const name = page.getByRole('textbox', { name: '学习树名称', exact: true })
    await name.fill('我的 Cordis 学习路线')
    await name.press('Enter')
    await headerTitle('我的 Cordis 学习路线')
    await sidebarTitle(root, '我的 Cordis 学习路线')
    const count = requests().length
    await page.reload()
    await row(root).click()
    await headerTitle('我的 Cordis 学习路线')
    await sidebarTitle(child, '插件热更新原理')
    await sidebarTitle(grandchild, '插件热更新实例')
    await row(grandchild).click()
    await active.locator('.st-question').and(page.getByText(grandchild, { exact: true })).waitFor()
    assert.equal(requests().length, count, '重开已命名的学习树不应重复请求标题')

    // Seed a tree as it would appear after upgrading from a version without titles.
    const other = '请介绍事件订阅的生命周期 QA_LAYOUT_SCALE ' + Date.now()
    const otherChild = '实际项目里如何清理事件订阅以免重复执行？'
    const titleEndpoint = '**/api/studyTree/generateTitle'
    await page.route(titleEndpoint, route => route.abort())
    await page.getByText('新会话', { exact: true }).first().click()
    await page.getByRole('button', { name: '以学习画布开始', exact: true }).click()
    await submit(page.locator('[data-composer-input][contenteditable=true]').first(), other)
    await submit(input, otherChild)
    await row(root).click()
    const toggle = page.getByRole('treeitem').filter({ has: row(other) }).locator('.st-tree-toggle')
    await toggle.click()
    await row(otherChild).waitFor({ state: 'hidden' })
    await page.unroute(titleEndpoint)
    await page.reload()
    await row(root).click()
    await headerTitle('我的 Cordis 学习路线')
    assert.ok(!requests().slice(count).some(line => line.includes(otherChild)), '折叠着的另一个主题无需补全子节点标题')
    await toggle.click()
    await sidebarTitle(otherChild, '事件订阅清理')
    await headerTitle('我的 Cordis 学习路线')
    await active.locator('.st-question').and(page.getByText(root, { exact: true })).waitFor()
    assert.deepEqual(failures, [])
    console.log('画布和目录标题通过，包括上下文追问、原问题保留、手动重命名、重开恢复和展开其他树的目录。')
  } catch (error) {
    await page.screenshot({ path: path.join(process.env.DSH_QA_OUTPUT, 'tree-titles-failure.png') })
    throw error
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
