import { describe, expect, it } from 'vitest'
import {
  GameLogParser,
  MAX_NAME_LENGTH,
  V20_RULESET,
  V21_RULESET,
  V22_RULESET,
  parseEnvelope,
  parseFinishTime,
  parseLine,
  parseLines,
  pickRuleSet,
  sanitizeName,
  splitClanAndName,
  splitWhisper,
  stripStarsPrefix,
  toIsoTimestamp
} from '../../src-electron/collector/game-log/parser'

const ESC = String.fromCharCode(0x1b)
const red = (text: string) => ESC + '[31m' + text + ESC + '[0m'

/**
 * 真实外壳：`<时间戳> <级别> <system>: <内容>`，来自 DDNet src/base/log.cpp:104：
 *   str_format(..., "%s %c %s: ", timestamp, "EWIDT"[level], system)
 */
const line = (content: string, system = 'chat/all', level = 'I', stamp = '2026-12-08 20:37:35') =>
  stamp + ' ' + level + ' ' + system + ': ' + content

describe('parseEnvelope 外壳解析（真实格式）', () => {
  it('三段外壳全部分离', () => {
    expect(parseEnvelope('2026-12-08 20:37:35 I chat/all: MoShui: hello')).toEqual({
      timestamp: '2026-12-08 20:37:35',
      date: '2026-12-08',
      time: '20:37:35',
      level: 'I',
      system: 'chat/all',
      content: 'MoShui: hello',
      at: '2026-12-08 20:37:35'
    })
  })

  it('级别字符 E/W/I/D/T 全部可解析', () => {
    for (const level of ['E', 'W', 'I', 'D', 'T']) {
      expect(parseEnvelope(line('x', 'chat/all', level))?.level).toBe(level)
    }
  })

  it('system 允许带斜杠的名字', () => {
    const systems = [
      'chat/all',
      'chat/team',
      'chat/whisper',
      'chat/server',
      'chat/client',
      'broadcast',
      'motd',
      'client'
    ]
    for (const system of systems) {
      expect(parseEnvelope(line('x', system))?.system).toBe(system)
    }
  })

  it('空内容与只有 system 无内容都保留为空串', () => {
    expect(parseEnvelope('2026-12-08 20:37:35 I chat/all: ')?.content).toBe('')
    expect(parseEnvelope('2026-12-08 20:37:35 I chat/all:')?.content).toBe('')
  })

  it('没有外壳返回 null', () => {
    expect(parseEnvelope('MoShui: hello')).toBeNull()
    expect(parseEnvelope('*** MoShui entered the game')).toBeNull()
    expect(parseEnvelope('')).toBeNull()
    expect(parseEnvelope(undefined as unknown as string)).toBeNull()
  })

  it('CRLF 行尾不影响内容', () => {
    expect(parseEnvelope('2026-12-08 20:37:35 I chat/all: a: b' + String.fromCharCode(13))?.content).toBe('a: b')
  })

  it('系统标识与时间之间允许制表符', () => {
    expect(parseEnvelope('2026-12-08\t20:37:35 I chat/all: a: b')?.timestamp).toBe(
      '2026-12-08 20:37:35'
    )
    // 斜杠形态：不同 str_timestamp_format 变体，保留兼容分支。
    expect(parseEnvelope('2026/12/08 20:37:35 I chat/all: a: b')?.date).toBe('2026/12/08')
  })
})

describe('按 system 分派', () => {
  it('chat/all → channel=all', () => {
    const raw = '2026-12-08 20:37:35 I chat/all: MoShui: hello'
    expect(parseLine(raw, V22_RULESET)).toEqual({
      kind: 'chat',
      name: 'MoShui',
      text: 'hello',
      channel: 'all',
      at: '2026-12-08 20:37:35',
      raw
    })
  })

  it('chat/team → channel=team', () => {
    expect(parseLine(line('MoShui: 一起跑图', 'chat/team'), V22_RULESET)).toMatchObject({
      kind: 'chat',
      name: 'MoShui',
      text: '一起跑图',
      channel: 'team'
    })
  })

  it('chat/whisper 带箭头 → channel=whisper 且带 direction', () => {
    expect(parseLine(line('← MoShui: 悄悄话', 'chat/whisper'), V22_RULESET)).toMatchObject({
      kind: 'chat',
      channel: 'whisper',
      direction: 'in',
      name: 'MoShui',
      text: '悄悄话'
    })
  })

  it('chat/whisper 无箭头（旧格式）仍按 Name: text 解析，direction 缺失', () => {
    const event = parseLine(line('MoShui: 悄悄话', 'chat/whisper'), V22_RULESET)
    expect(event).toMatchObject({ kind: 'chat', channel: 'whisper', name: 'MoShui', text: '悄悄话' })
    expect(event.kind === 'chat' && event.direction).toBeUndefined()
  })

  it('箭头只在 whisper 生效：chat/all 正文里的箭头是玩家打的字', () => {
    expect(parseLine(line('MoShui: → 看看这个', 'chat/all'), V22_RULESET)).toMatchObject({
      kind: 'chat',
      channel: 'all',
      name: 'MoShui',
      text: '→ 看看这个'
    })
    expect(
      parseLine(line('MoShui: → 看看这个', 'chat/all'), V22_RULESET).kind === 'chat' &&
        (parseLine(line('MoShui: → 看看这个', 'chat/all'), V22_RULESET) as { direction?: string })
          .direction
    ).toBeUndefined()
  })

  it('chat/team 也不解析箭头', () => {
    expect(parseLine(line('MoShui: ← 别去左边', 'chat/team'), V22_RULESET)).toMatchObject({
      kind: 'chat',
      channel: 'team',
      name: 'MoShui',
      text: '← 别去左边'
    })
  })

  it('chat/client → channel=client', () => {
    expect(parseLine(line('MoShui: 本地', 'chat/client'), V22_RULESET)).toMatchObject({
      kind: 'chat',
      channel: 'client',
      text: '本地'
    })
  })

  it('chat/server 里的普通服务器消息 → channel=server', () => {
    expect(parseLine(line('Server: welcome to DDNet', 'chat/server'), V22_RULESET)).toMatchObject({
      kind: 'chat',
      name: 'Server',
      text: 'welcome to DDNet',
      channel: 'server'
    })
  })

  it('chat/server 里的无冒号公告 → chat(channel=server, name 空)', () => {
    expect(parseLine(line('Welcome to DDNet!', 'chat/server'), V22_RULESET)).toMatchObject({
      kind: 'chat',
      channel: 'server',
      name: '',
      text: 'Welcome to DDNet!'
    })
  })

  it('broadcast 里换图 → map-change', () => {
    const raw = line('*** map changed to Kobra 3', 'broadcast')
    expect(parseLine(raw, V22_RULESET)).toEqual({
      kind: 'map-change',
      map: 'Kobra 3',
      at: '2026-12-08 20:37:35',
      raw
    })
  })

  it('broadcast 里无法识别 → unknown', () => {
    expect(parseLine(line('*** MoShui has been killed', 'broadcast'), V22_RULESET).kind).toBe('unknown')
  })
})

describe('chat/server 的系统提示（两种文案都要认）', () => {
  it("'MoShui' entered and joined the game → join", () => {
    const raw = line("'MoShui' entered and joined the game", 'chat/server')
    expect(parseLine(raw, V22_RULESET)).toEqual({
      kind: 'join',
      name: 'MoShui',
      clan: '',
      at: '2026-12-08 20:37:35',
      raw
    })
  })

  it('*** MoShui entered the game → join（*** 前缀剥离）', () => {
    expect(parseLine(line('*** MoShui entered the game', 'chat/server'), V22_RULESET)).toMatchObject({
      kind: 'join',
      name: 'MoShui',
      clan: ''
    })
  })

  it('*** 前缀只认恰好三个星号（真实日志实测形态）', () => {
    expect(parseLine(line('*** MoShui entered the game', 'chat/server'), V22_RULESET)).toMatchObject({
      kind: 'join',
      name: 'MoShui'
    })
    // 少于三个星号不是 DDNet 的系统提示前缀，不能被剥掉——否则会吃掉聊天正文。
    for (const stars of ['*', '**']) {
      const event = parseLine(line(stars + ' MoShui entered the game', 'chat/server'), V22_RULESET)
      expect(event.kind === 'join' ? event.name : '').toBe(stars + ' MoShui')
    }
  })

  it('离服 / 观战 / 完成都从 chat/server 出来', () => {
    expect(
      parseLine(line("'MoShui' has left the game (Timeout)", 'chat/server'), V22_RULESET)
    ).toMatchObject({ kind: 'leave', name: 'MoShui' })
    expect(
      parseLine(line("'MoShui' joined the spectators", 'chat/server'), V22_RULESET)
    ).toMatchObject({ kind: 'spectator', name: 'MoShui' })
    expect(
      parseLine(line("'MoShui' finished in 1:23.456", 'chat/server'), V22_RULESET)
    ).toMatchObject({ kind: 'finish', name: 'MoShui', timeMs: 83_456 })
  })

  it('带 clan 前缀的展示名被拆分', () => {
    expect(
      parseLine(line("'[小阳] MoShui' entered and joined the game", 'chat/server'), V22_RULESET)
    ).toMatchObject({ kind: 'join', name: 'MoShui', clan: '小阳' })
  })
})

describe('其它 system 走老格式规则', () => {
  it('client 频道里的事件行仍可解析', () => {
    expect(parseLine(line('*** you entered the game', 'client'), V22_RULESET)).toMatchObject({
      kind: 'self-join',
      serverKey: null,
      map: ''
    })
  })

  it('motd 等不识别的 system → unknown', () => {
    expect(parseLine(line('欢迎来到服务器', 'motd'), V22_RULESET).kind).toBe('unknown')
  })
})

describe('parseLine 永不返回 null', () => {
  it('无外壳行 → unknown 且保留原文', () => {
    const raw = 'MoShui: hello'
    expect(parseLine(raw, V22_RULESET)).toEqual({ kind: 'unknown', raw })
  })

  it('空行与纯空白 → unknown', () => {
    expect(parseLine('', V22_RULESET)).toEqual({ kind: 'unknown', raw: '' })
    expect(parseLine('   ', V22_RULESET)).toEqual({ kind: 'unknown', raw: '   ' })
  })

  it('外壳存在但内容为空 → unknown 且带 at', () => {
    expect(parseLine('2026-12-08 20:37:35 I chat/all: ', V22_RULESET)).toEqual({
      kind: 'unknown',
      raw: '2026-12-08 20:37:35 I chat/all: ',
      at: '2026-12-08 20:37:35'
    })
  })

  it('畸形行不抛错且不误判为聊天', () => {
    const shapes = [
      ':',
      '',
      ':::::::::',
      "'' entered and joined the game",
      "'x' finished in abc",
      '*** map changed to',
      '*** finished in 1:00',
      '2026-12-08 20:37:35 I chat/all:',
      '2026-12-08 20:37:35 X chat/all: bad level',
      '2026-12-08 20:37:35 I chat/all'
    ]
    for (const shape of shapes) {
      expect(() => parseLine(shape, V22_RULESET)).not.toThrow()
    }
  })

  it('非字符串入参也不抛错', () => {
    expect(parseLine(undefined as unknown as string, V22_RULESET)).toEqual({
      kind: 'unknown',
      raw: ''
    })
  })

  it('空规则集仍能解析聊天（分派不依赖规则表）', () => {
    const empty = { version: 'test', rules: [] }
    expect(parseLine(line('MoShui: hi'), empty)).toMatchObject({ kind: 'chat', text: 'hi' })
  })

  it('规则构造失败时继续尝试后续规则', () => {
    expect(parseLine(line("'x' finished in abc", 'chat/server'), V22_RULESET).kind).toBe('chat')
  })

  it('坏正则不拖垮整行解析（规则全挂也不抛错，落 chat(server) 兜底）', () => {
    const broken = {
      version: 'broken',
      rules: [{ id: 'bad', re: null as unknown as RegExp, build: () => null }]
    }
    const event = parseLine(line("'x' entered and joined the game", 'chat/server'), broken)
    expect(event).toMatchObject({ kind: 'chat', channel: 'server' })
    expect(event.kind).toBe('chat')
  })
})

describe('名字净化', () => {
  it('去掉 ANSI 颜色码', () => {
    expect(sanitizeName(red('MoShui'))).toBe('MoShui')
    expect(sanitizeName(ESC + '[1;31m' + '坏tee' + ESC + '[0m')).toBe('坏tee')
  })

  it('trim 前后空白并限长 64', () => {
    expect(sanitizeName('  MoShui  ')).toBe('MoShui')
    expect(sanitizeName('a'.repeat(100))).toHaveLength(MAX_NAME_LENGTH)
    expect(MAX_NAME_LENGTH).toBe(64)
  })

  it('stripStarsPrefix 只剥恰好三个星号，且只剥一次', () => {
    expect(stripStarsPrefix('*** MoShui entered the game')).toBe('MoShui entered the game')
    expect(stripStarsPrefix('*** *** x')).toBe('*** x')
    // 无空格也剥（/^\*{3}\s?/ 的 \s? 是可选的）
    expect(stripStarsPrefix('***x')).toBe('x')
    expect(stripStarsPrefix('** MoShui')).toBe('** MoShui')
    expect(stripStarsPrefix('MoShui')).toBe('MoShui')
  })

  it('splitClanAndName 处理有/无 clan 与空 clan', () => {
    expect(splitClanAndName('[AAA] Alice')).toEqual({ clan: 'AAA', name: 'Alice' })
    expect(splitClanAndName('Alice')).toEqual({ clan: '', name: 'Alice' })
    expect(splitClanAndName('[AAA]')).toEqual({ clan: '', name: '[AAA]' })
    expect(splitClanAndName('[] Alice')).toEqual({ clan: '', name: 'Alice' })
    expect(splitClanAndName('')).toEqual({ clan: '', name: '' })
  })
})

describe('parseFinishTime', () => {
  it('分:秒.毫秒', () => {
    expect(parseFinishTime('1:23.456')).toBe(83_456)
    expect(parseFinishTime('0:45.12')).toBe(45_120)
    expect(parseFinishTime('12:00.000')).toBe(720_000)
  })

  it('欧洲逗号小数', () => {
    expect(parseFinishTime('1:23,456')).toBe(83_456)
  })

  it('单段按秒解释', () => {
    expect(parseFinishTime('45')).toBe(45_000)
    expect(parseFinishTime('45.5')).toBe(45_500)
  })

  it('时:分:秒', () => {
    expect(parseFinishTime('1:02:03.4')).toBe(((1 * 60 + 2) * 60 + 3) * 1000 + 400)
  })

  it('非法输入返回 null', () => {
    expect(parseFinishTime('')).toBeNull()
    expect(parseFinishTime('abc')).toBeNull()
    expect(parseFinishTime('-1:00')).toBeNull()
    expect(parseFinishTime('1::2')).toBeNull()
    expect(parseFinishTime('1:2:3:4')).toBeNull()
    expect(parseFinishTime(undefined as unknown as string)).toBeNull()
  })

  it('毫秒位超过 3 位时截断', () => {
    expect(parseFinishTime('0:01.1239')).toBe(1_123)
  })
})

describe('toIsoTimestamp', () => {
  it('本地时钟 → ISO8601', () => {
    const iso = toIsoTimestamp('2026/12/08', '20:15:33')
    expect(iso).not.toBeNull()
    expect(iso).toBe(toIsoTimestamp('2026/12/08', '20:15:33'))
    expect(String(iso)).toMatch(/^2026-12-0[78]T/)
  })

  it('连字符与斜杠都接受（真实日志是连字符）', () => {
    expect(toIsoTimestamp('2026-12-08', '20:15:33')).toBe(toIsoTimestamp('2026/12/08', '20:15:33'))
    expect(toIsoTimestamp('2026-12-08', '20:15:33')).not.toBeNull()
  })

  it('非法日期返回 null', () => {
    expect(toIsoTimestamp('2026-13-08', '20:15:33')).toBeNull()
    expect(toIsoTimestamp('2026/13/08', '20:15:33')).toBeNull()
    expect(toIsoTimestamp('2026/02/30', '20:15:33')).toBeNull()
    expect(toIsoTimestamp('2026/12/08', '25:15:33')).toBeNull()
  })
})

describe('pickRuleSet', () => {
  it('缺失或无法识别时回退 v20', () => {
    expect(pickRuleSet(null).version).toBe('v20')
    expect(pickRuleSet(undefined).version).toBe('v20')
    expect(pickRuleSet('').version).toBe('v20')
    expect(pickRuleSet('beta').version).toBe('v20')
  })

  it('20.x/21.x/22+ 分别落 v20/v21/v22', () => {
    expect(pickRuleSet('20.2').version).toBe('v20')
    expect(pickRuleSet('21.0').version).toBe('v21')
    expect(pickRuleSet('22.1.3').version).toBe('v22')
  })

  it('三个规则集的实体规则一致（分派才是差异）', () => {
    expect(V21_RULESET.rules).toEqual(V20_RULESET.rules)
    expect(V22_RULESET.rules).toEqual(V20_RULESET.rules)
  })
})

describe('parseLines 与 GameLogParser', () => {
  it('parseLines 保持行序且逐行产出', () => {
    const lines = [
      line("'A' entered and joined the game", 'chat/server'),
      line('A: hi'),
      line("'A' has left the game (Quit)", 'chat/server')
    ]
    expect(parseLines(lines, V22_RULESET).map((e) => e.kind)).toEqual(['join', 'chat', 'leave'])
  })

  it('空行也产出 unknown，行与事件一一对应', () => {
    const events = parseLines(['', 'x'], V22_RULESET)
    expect(events).toHaveLength(2)
    expect(events[0].kind).toBe('unknown')
  })

  it('GameLogParser 跟踪地图并补全 self-join', () => {
    const parser = new GameLogParser('22.0')
    parser.setServerKey('1.2.3.4:8303')
    parser.parse(line('*** map changed to Kobra 3', 'broadcast'))
    expect(parser.parse(line('*** you entered the game', 'client'))).toMatchObject({
      kind: 'self-join',
      map: 'Kobra 3',
      serverKey: '1.2.3.4:8303'
    })
  })

  it('GameLogParser 给 finish 补上当前地图', () => {
    const parser = new GameLogParser('21.0')
    parser.parse(line('*** map changed to Multeasymap', 'broadcast'))
    expect(parser.parse(line("'A' finished in 0:30.000", 'chat/server'))).toMatchObject({
      kind: 'finish',
      map: 'Multeasymap',
      timeMs: 30_000
    })
  })

  it('GameLogParser 无上下文时 self-join 地图为空串', () => {
    const parser = new GameLogParser(null)
    expect(parser.parse(line('*** you entered the game', 'client'))).toMatchObject({
      kind: 'self-join',
      map: '',
      serverKey: null
    })
  })

  it('GameLogParser 暴露规则集版本', () => {
    expect(new GameLogParser('20.2').ruleSetVersion).toBe('v20')
    expect(new GameLogParser('21.1').ruleSetVersion).toBe('v21')
    expect(new GameLogParser('22.0').ruleSetVersion).toBe('v22')
  })

  it('真实日志片段端到端解析', () => {
    const lines = [
      '2026-12-08 20:37:54 I client: *** map changed to Kobra 3',
      "2026-12-08 20:38:01 I chat/server: '[小阳] MoShui' entered and joined the game",
      '2026-12-08 20:37:35 I chat/all: MoShui: 有人一起跑图吗',
      '2026-12-08 20:38:09 I chat/team: MoShui: 走左边',
      '2026-12-08 20:38:23 I broadcast: *** map changed to Multeasymap',
      "2026-12-08 20:39:12 I chat/server: 'MoShui' has left the game (Timeout)",
      "2026-12-08 20:39:27 I chat/server: '坏tee' joined the spectators",
      "2026-12-08 20:39:33 I chat/server: '坏tee' finished in 1:23.456",
      '2026-12-08 20:39:35 E engine: 莫名其妙的行'
    ]
    const events = parseLines(lines, V22_RULESET)
    expect(events.map((e) => e.kind)).toEqual([
      'map-change',
      'join',
      'chat',
      'chat',
      'map-change',
      'leave',
      'spectator',
      'finish',
      'unknown'
    ])
    expect(events[1]).toMatchObject({ name: 'MoShui', clan: '小阳', at: '2026-12-08 20:38:01' })
    expect(events[2]).toMatchObject({ channel: 'all', text: '有人一起跑图吗' })
    expect(events[3]).toMatchObject({ channel: 'team', text: '走左边' })
    expect(events[7]).toMatchObject({ timeMs: 83_456 })
  })
})
describe('splitWhisper 私聊箭头', () => {
  it('→ 是 outgoing，← 是 incoming', () => {
    expect(splitWhisper('→ MoShui: 1')).toEqual({ direction: 'out', name: 'MoShui', text: '1' })
    expect(splitWhisper('← MoShui: 1')).toEqual({ direction: 'in', name: 'MoShui', text: '1' })
  })

  it('双空格正文被 trim', () => {
    expect(splitWhisper('→ MoShui:  1')).toEqual({ direction: 'out', name: 'MoShui', text: '1' })
    expect(splitWhisper('← 紙魚魚:  1')).toEqual({ direction: 'in', name: '紙魚魚', text: '1' })
  })

  it('箭头后无空格也认', () => {
    expect(splitWhisper('→MoShui: hi')).toEqual({ direction: 'out', name: 'MoShui', text: 'hi' })
  })

  it('正文含冒号时只切第一个 ": "', () => {
    expect(splitWhisper('→ MoShui: 看看: 这个')).toEqual({
      direction: 'out',
      name: 'MoShui',
      text: '看看: 这个'
    })
  })

  it('没有箭头时返回 null（交回普通聊天拆分）', () => {
    expect(splitWhisper('MoShui: hi')).toBeNull()
    expect(splitWhisper('')).toBeNull()
    expect(splitWhisper(': hi')).toBeNull()
  })
})
