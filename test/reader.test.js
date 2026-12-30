import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'

const mem = new Map()
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) }
const { formatDuration, calcBestStreak } = await import('../src/lib/stats.js')
const db = await import('../src/lib/db.js')

test('тривалість: ніколи не показує «60 хв»', () => {
  assert.equal(formatDuration(0), '0 хв')
  assert.equal(formatDuration(20), '<1 хв')
  assert.equal(formatDuration(3590), '1 год')
  assert.equal(formatDuration(7190), '2 год')
  assert.equal(formatDuration(5400), '1 год 30 хв')
})

test('найдовша серія рахується через межу місяця', () => {
  const d = (date) => ({ date, seconds: 100 })
  assert.equal(calcBestStreak([d('2026-11-29'), d('2026-11-30'), d('2026-12-01'), d('2026-12-05')]), 3)
})

test('повна копія повертає книгу разом із файлом, а старий бекап не затирає новіший прогрес', async () => {
  await db.putFile('b1', new File(['текст книги'], 'kobzar.fb2'))
  await db.putBook({ id: 'b1', title: 'Кобзар', fileName: 'kobzar.fb2', progress: 0.3 })
  mem.set('tr-goal', '{"2026":24}')
  const full = await db.exportFull()

  await new Promise((r) => setTimeout(r, 5))
  await db.updateBook('b1', { progress: 0.8 })
  await db.restoreFrom(full)
  assert.equal((await db.getBook('b1')).progress, 0.8)

  await db.deleteBook('b1')
  mem.clear()
  assert.equal(await db.restoreFrom(full), 1)
  assert.equal((await db.getBook('b1')).progress, 0.3)
  assert.equal(await (await db.getFile('b1')).text(), 'текст книги')
  assert.equal(mem.get('tr-goal'), '{"2026":24}')
})

test('чужий файл не приймається', async () => {
  await assert.rejects(db.restoreFrom(new Blob(['{"app":"інше"}'])), /Trickster/)
})
