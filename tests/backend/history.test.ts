import { describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src-electron/services/Database'
import { HistoryService } from '../../src-electron/services/History'

function settingsStub() {
  return { get: () => ({ historyRetentionDays: 90 }) }
}

describe('历史与通知存储', () => {
  it('记录 presence 事件时写入 player_name 并可按玩家过滤', () => {
    const database = new AppDatabase(':memory:')
    const history = new HistoryService(database, settingsStub() as never)

    history.record({
      playerName: 'Alice',
      type: 'online',
      serverAddress: 'srv:8303',
      serverName: 'Server A',
      map: 'Linear'
    })
    history.record({
      playerName: 'Bob',
      type: 'offline',
      serverAddress: 'srv:8303'
    })

    const all = history.query({})
    expect(all.total).toBe(2)
    expect(all.events.map((event) => event.playerName).sort()).toEqual(['Alice', 'Bob'])

    const filtered = history.query({ playerName: 'alice' })
    expect(filtered.total).toBe(1)
    expect(filtered.events[0]).toMatchObject({ playerName: 'Alice', type: 'online' })

    database.close()
  })

  it('finish 事件写入 finish_events 且可导出', () => {
    const database = new AppDatabase(':memory:')
    const history = new HistoryService(database, settingsStub() as never)

    history.record({
      playerName: 'Alice',
      type: 'finish',
      map: 'Kobra',
      payload: { time: 12.34, timestamp: 1700000000, eventKey: 'alice:kobra:1700000000' }
    })

    expect(history.query({ type: 'finish' }).total).toBe(1)
    expect(history.export('csv')).toContain('Kobra')

    database.close()
  })

  it('rename 事件可按类型查询并导出 from/to', () => {
    const database = new AppDatabase(':memory:')
    const history = new HistoryService(database, settingsStub() as never)

    history.record({
      playerName: 'Alice',
      type: 'rename',
      payload: { from: 'Alice', to: 'Bob' }
    })
    history.record({
      playerName: 'Alice',
      type: 'online',
      serverAddress: 'srv:8303'
    })

    const renamed = history.query({ type: 'rename' })
    expect(renamed.total).toBe(1)
    expect(renamed.events[0]).toMatchObject({
      type: 'rename',
      payload: { from: 'Alice', to: 'Bob' }
    })
    expect(history.export('json')).toContain('"to": "Bob"')
    expect(history.export('csv')).toContain('Bob')

    database.close()
  })
})

