import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LogTailer, incompleteUtf8TailLength } from '../../src-electron/collector/game-log/tail'

const temps: string[] = []

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddnetx-tail-'))
  temps.push(dir)
  return dir
}

function makeFile(name = 'ddnet.log', content = ''): string {
  const file = path.join(makeDir(), name)
  fs.writeFileSync(file, content, 'utf8')
  return file
}

function append(file: string, content: string): void {
  fs.appendFileSync(file, content, 'utf8')
}

/** 造一个 tailer，但只用手动 poll() 驱动，避免依赖真实定时器。 */
function collect(file: string, opts?: { maxChunkBytes?: number; pollMs?: number }) {
  const lines: string[] = []
  const tailer = new LogTailer(file, opts)
  tailer.start((batch) => {
    lines.push(...batch)
  })
  return {
    tailer,
    lines,
    poll(times = 1) {
      for (let i = 0; i < times; i += 1) {
        tailer.poll()
      }
      return lines
    }
  }
}

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('LogTailer 起始位置', () => {
  it('从文件末尾开始，不重放历史', () => {
    const file = makeFile('ddnet.log', '历史行1\n历史行2\n')
    const t = collect(file)

    expect(t.tailer.getOffset()).toBe(Buffer.byteLength('历史行1\n历史行2\n'))
    t.poll()
    expect(t.lines).toEqual([])
  })

  it('只产出 start 之后追加的内容', () => {
    const file = makeFile('ddnet.log', '旧行\n')
    const t = collect(file)

    append(file, '新行A\n新行B\n')
    t.poll()

    expect(t.lines).toEqual(['新行A', '新行B'])
  })

  it('文件尚不存在时 start 不抛错，之后出现则从头读', () => {
    const dir = makeDir()
    const file = path.join(dir, 'later.log')
    const t = collect(file)

    expect(() => t.poll()).not.toThrow()
    expect(t.lines).toEqual([])

    fs.writeFileSync(file, '迟到的一行\n', 'utf8')
    t.poll()

    expect(t.lines).toEqual(['迟到的一行'])
  })

  it('offset 随读取推进', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file)
    expect(t.tailer.getOffset()).toBe(0)

    append(file, 'abc\n')
    t.poll()
    expect(t.tailer.getOffset()).toBe(4)

    append(file, 'de\n')
    t.poll()
    expect(t.tailer.getOffset()).toBe(7)
  })
})

describe('LogTailer 行切分', () => {
  it('CRLF 行去掉尾部 \\r', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file)

    append(file, '第一行\r\n第二行\r\n')
    t.poll()

    expect(t.lines).toEqual(['第一行', '第二行'])
  })

  it('不完整尾行留到下一次', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file)

    append(file, '完整行\n未完')
    t.poll()
    expect(t.lines).toEqual(['完整行'])

    append(file, '成的行\n')
    t.poll()
    expect(t.lines).toEqual(['完整行', '未完成的行'])
  })

  it('空行也被交付（由解析层决定语义）', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file)

    append(file, 'a\n\nb\n')
    t.poll()

    expect(t.lines).toEqual(['a', '', 'b'])
  })

  it('一次追加多行只回调一次', () => {
    const file = makeFile('ddnet.log', '')
    const batches: string[][] = []
    const tailer = new LogTailer(file)
    tailer.start((lines) => batches.push(lines))

    append(file, '1\n2\n3\n')
    tailer.poll()

    expect(batches).toEqual([['1', '2', '3']])
  })

  it('没有新增内容时不回调', () => {
    const file = makeFile('ddnet.log', '')
    const batches: string[][] = []
    const tailer = new LogTailer(file)
    tailer.start((lines) => batches.push(lines))

    tailer.poll()
    tailer.poll()

    expect(batches).toEqual([])
  })

  it('消费方抛错不打断 tailer', () => {
    const file = makeFile('ddnet.log', '')
    const tailer = new LogTailer(file)
    tailer.start(() => {
      throw new Error('消费方炸了')
    })

    append(file, 'a\n')
    expect(() => tailer.poll()).not.toThrow()

    append(file, 'b\n')
    expect(() => tailer.poll()).not.toThrow()
    expect(tailer.getOffset()).toBe(4)
  })
})

describe('LogTailer 截断与轮转', () => {
  it('文件变小视为截断，offset 归零并重读', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file)

    append(file, '第一段内容\n')
    t.poll()
    expect(t.lines).toEqual(['第一段内容'])

    // 截断：内容重写得更短
    fs.writeFileSync(file, '新\n', 'utf8')
    t.poll()

    expect(t.lines).toEqual(['第一段内容', '新'])
    expect(t.tailer.getOffset()).toBe(Buffer.byteLength('新\n'))
  })

  it('同长度重写也能靠 size < offset 之外的变化被发现（截断到更短再写长）', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file)

    append(file, 'aaaaaaaaaa\n')
    t.poll()

    fs.writeFileSync(file, '', 'utf8')
    t.poll()
    append(file, 'bbbbbbbbbbbbbb\n')
    t.poll()

    expect(t.lines).toEqual(['aaaaaaaaaa', 'bbbbbbbbbbbbbb'])
  })

  it('轮转：文件被删除后重建，从头读新文件', () => {
    const dir = makeDir()
    const file = path.join(dir, 'ddnet.log')
    fs.writeFileSync(file, '', 'utf8')
    const t = collect(file)

    append(file, '旧文件行\n')
    t.poll()
    expect(t.lines).toEqual(['旧文件行'])

    // 模拟轮转：删除后换上新文件
    fs.rmSync(file)
    expect(() => t.poll()).not.toThrow()
    expect(t.lines).toEqual(['旧文件行'])

    fs.writeFileSync(file, '新文件行\n', 'utf8')
    t.poll()

    expect(t.lines).toEqual(['旧文件行', '新文件行'])
  })

  it('轮转后待拼接的半行被丢弃，不会跨文件拼接', () => {
    const dir = makeDir()
    const file = path.join(dir, 'ddnet.log')
    fs.writeFileSync(file, '', 'utf8')
    const t = collect(file)

    append(file, '半行')
    t.poll()
    expect(t.lines).toEqual([])

    fs.rmSync(file)
    t.poll()
    fs.writeFileSync(file, '全新内容\n', 'utf8')
    t.poll()

    expect(t.lines).toEqual(['全新内容'])
  })

  it('截断时清空待拼接的半行', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file)

    append(file, '残留半行')
    t.poll()

    // 重写得比 offset 短 → 判定截断 → 清空 pending 后重读。
    fs.writeFileSync(file, '净\n', 'utf8')
    t.poll()

    expect(t.lines).toEqual(['净'])
  })

  it('短暂缺失（同一文件回来）不重放：offset 保留，只读新增内容', () => {
    const dir = makeDir()
    const file = path.join(dir, 'ddnet.log')
    fs.writeFileSync(file, '', 'utf8')
    const t = collect(file)

    append(file, '第一段\n')
    t.poll()
    expect(t.lines).toEqual(['第一段'])
    const offset = t.tailer.getOffset()

    // 模拟「文件暂时消失一下」：stat 失败，但底层文件没换（用重命名来回模拟）。
    const parked = path.join(dir, 'parked.log')
    fs.renameSync(file, parked)
    expect(() => t.poll()).not.toThrow()
    // 关键：缺失期间 offset 不能被清零。
    expect(t.tailer.getOffset()).toBe(offset)
    expect(t.lines).toEqual(['第一段'])

    // 同一个文件回来了（内容一致）→ 不能重放旧内容。
    fs.renameSync(parked, file)
    t.poll()
    expect(t.lines).toEqual(['第一段'])

    // 继续追加，只读到新增的行。
    append(file, '第二段\n')
    t.poll()
    expect(t.lines).toEqual(['第一段', '第二段'])
  })

  it('轮转（换了新文件）后从新文件头开始读', () => {
    const dir = makeDir()
    const file = path.join(dir, 'ddnet.log')
    fs.writeFileSync(file, '', 'utf8')
    const t = collect(file)

    append(file, '旧文件行\n')
    t.poll()
    expect(t.lines).toEqual(['旧文件行'])

    // 真实轮转：旧文件被改名归档，新文件是**另一个 inode**。
    fs.renameSync(file, path.join(dir, 'ddnet.log.1'))
    fs.writeFileSync(file, '新文件第一行\n新文件第二行\n', 'utf8')

    t.poll()
    expect(t.lines).toEqual(['旧文件行', '新文件第一行', '新文件第二行'])
    expect(t.tailer.getOffset()).toBe(Buffer.byteLength('新文件第一行\n新文件第二行\n'))
  })

  it('缺失后出现的是新文件（inode 变了）→ 归零重读，不沿用旧 offset', () => {
    const dir = makeDir()
    const file = path.join(dir, 'ddnet.log')
    fs.writeFileSync(file, '', 'utf8')
    const t = collect(file)

    append(file, '旧内容\n')
    t.poll()
    expect(t.lines).toEqual(['旧内容'])

    fs.rmSync(file)
    t.poll()
    // 新文件比旧文件长：仅靠 size < offset 发现不了，必须靠 inode 变化。
    fs.writeFileSync(file, '新内容第一行\n新内容第二行\n新内容第三行\n', 'utf8')
    t.poll()

    expect(t.lines).toEqual(['旧内容', '新内容第一行', '新内容第二行', '新内容第三行'])
  })

  it('已知局限：原地重写且长度不减少时探测不到（M0 只用 size 启发式）', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file)

    append(file, '残留')
    t.poll()

    // 7 字节 > offset 6，size 启发式看不到这次替换；尾部新增的换行会与旧 pending 拼接。
    fs.writeFileSync(file, '干净\n', 'utf8')
    t.poll()

    // 记录当前行为：宁可拼出半行，也不误判为截断而重放整个文件。
    // M1 需要引入更强的信号（文件头指纹 / 首行比对）才能覆盖这种情况。
    expect(t.lines).toEqual(['残留'])
  })
})

describe('LogTailer 大文件与分块', () => {
  it('单次读取不超过 maxChunkBytes，多轮 poll 补齐', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file, { maxChunkBytes: 32 })

    const payload = Array.from({ length: 20 }, (_v, i) => '行' + i).join('\n') + '\n'
    append(file, payload)

    t.poll()
    expect(t.lines.length).toBeLessThan(20)
    expect(t.tailer.getOffset()).toBeLessThanOrEqual(32)

    // 连续 poll 直到读完，最多 20 轮足够。
    t.poll(20)
    expect(t.lines).toEqual(Array.from({ length: 20 }, (_v, i) => '行' + i))
  })

  it('默认上限 256 KB：一次追加 300 KB 需要分块读取', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file)

    const line = 'x'.repeat(1023) + '\n'
    append(file, line.repeat(300))

    t.poll()
    expect(t.tailer.getOffset()).toBeLessThanOrEqual(256 * 1024)

    t.poll(5)
    expect(t.lines.length).toBe(300)
  })

  it('分块切点多字节字符时不产生替换字符', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file, { maxChunkBytes: 8 })

    // 每个汉字 3 字节，8 字节的块必然切在字符中间。
    const text = '中文测试内容很多行\n'
    append(file, text)

    t.poll(10)

    expect(t.lines).toEqual(['中文测试内容很多行'])
    expect(t.lines.join('')).not.toContain(String.fromCharCode(0xfffd))
  })

  it('incompleteUtf8TailLength 只回报落在字符中间的字节数', () => {
    const ascii = Buffer.from('abc', 'utf8')
    expect(incompleteUtf8TailLength(ascii, 0, ascii.length)).toBe(0)

    const cn = Buffer.from('中', 'utf8')
    expect(cn.length).toBe(3)
    expect(incompleteUtf8TailLength(cn, 0, 1)).toBe(1)
    expect(incompleteUtf8TailLength(cn, 0, 2)).toBe(2)
    expect(incompleteUtf8TailLength(cn, 0, 3)).toBe(0)
  })

  it('超长半行不会无限增长（pending 有上限）', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file, { maxChunkBytes: 16 })

    // 每次追加都不带换行，累计超过上限后应丢弃最旧部分且不抛错。
    for (let i = 0; i < 50; i += 1) {
      append(file, 'xxxxxxxxxx')
      t.poll()
    }
    append(file, '\n')
    t.poll()

    expect(t.lines.length).toBe(1)
    expect(t.lines[0].length).toBeLessThanOrEqual(16 * 4)
  })
})

describe('LogTailer 生命周期', () => {
  it('start 可重复调用，不重置 offset', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file)

    append(file, '第一行\n')
    t.poll()
    const offset = t.tailer.getOffset()

    const second: string[] = []
    t.tailer.start((lines) => second.push(...lines))
    expect(t.tailer.getOffset()).toBe(offset)

    append(file, '第二行\n')
    t.tailer.poll()

    expect(second).toEqual(['第二行'])
  })

  it('重复 start 不会跳过两次 start 之间写入的行', () => {
    const file = makeFile('ddnet.log', '')
    const t = collect(file)

    append(file, 'a\n')
    t.poll()

    // 上次 poll 之后写入，但发生在第二次 start 之前。
    append(file, 'b\n')

    const second: string[] = []
    t.tailer.start((lines) => second.push(...lines))
    t.tailer.poll()

    expect(second).toEqual(['b'])
  })

  it('定时器按 pollMs 触发，stop() 后停止', async () => {
    vi.useFakeTimers()
    try {
      const file = makeFile('ddnet.log', '')
      const batches: string[][] = []
      const tailer = new LogTailer(file, { pollMs: 50 })
      tailer.start((lines) => batches.push(lines))

      append(file, 'a\n')
      await vi.advanceTimersByTimeAsync(50)
      expect(batches).toEqual([['a']])

      tailer.stop()
      append(file, 'b\n')
      await vi.advanceTimersByTimeAsync(500)
      expect(batches).toEqual([['a']])
    } finally {
      vi.useRealTimers()
    }
  })

  it('stop() 幂等', () => {
    const tailer = new LogTailer(makeFile('ddnet.log', ''))
    tailer.start(() => {})
    expect(() => {
      tailer.stop()
      tailer.stop()
    }).not.toThrow()
  })
})
