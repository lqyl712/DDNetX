#!/usr/bin/env node
/**
 * UDP 探测诊断：为什么 20 台全失败？
 * 逐项排查：DNS / 0.6 请求 / 扩展请求 / 国内服务器 / 本地回环
 */
import dgram from 'node:dgram'
import { lookup } from 'node:dns/promises'
import { performance } from 'node:perf_hooks'

const TARGETS = [
  // 国内 DDNet（如果有）
  { label: 'CN-Test-A', addr: 'ddnet.org:8303' },
  { label: 'EU-Sample', addr: '2.27.41.228:8303' },
]

function buildVanilla(token) {
  return Buffer.concat([Buffer.from([0xff,0xff,0xff,0xff]), Buffer.from('gie3','ascii'), Buffer.from([token & 0xff])])
}
/** 扩展请求：xe + extra_token(2,BE) + reserved(2) + 0xff*4 + gie3 + token */
function buildExtended(token, extra) {
  return Buffer.concat([
    Buffer.from('xe', 'ascii'),
    Buffer.from([(extra >> 8) & 0xff, extra & 0xff]),
    Buffer.from([0x00, 0x00]),
    Buffer.from([0xff, 0xff, 0xff, 0xff]),
    Buffer.from('gie3', 'ascii'),
    Buffer.from([token & 0xff])
  ])
}

function probe(host, port, packet, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4')
    const t0 = performance.now()
    let done = false
    const fin = (v) => {
      if (done) return
      done = true
      try {
        s.close()
      } catch {
        // 探测已结束，关闭失败无影响。
      }
      resolve(v)
    }
    const timer = setTimeout(() => fin({ ok:false, err:'timeout' }), timeoutMs)
    s.on('error', e => { clearTimeout(timer); fin({ ok:false, err:e.message }) })
    s.on('message', (m) => { clearTimeout(timer); fin({ ok:true, ms:+(performance.now()-t0).toFixed(1), bytes:m.length, head:m.slice(0,24).toString('latin1').replace(/\0/g,'·') }) })
    s.send(packet, port, host, e => { if (e) { clearTimeout(timer); fin({ ok:false, err:e.message }) } })
  })
}

async function main() {
  console.log('=== 1. DNS 解析 ===')
  for (const t of TARGETS) {
    const [h] = t.addr.split(':')
    try {
      const r = await lookup(h)
      console.log(`  ${t.label} ${h} -> ${r.address} (${r.family})`)
    } catch (e) {
      console.log(`  ${t.label} ${h} DNS FAIL: ${e.message}`)
    }
  }

  console.log('\n=== 2. vanilla gie3 探测 ===')
  for (const t of TARGETS) {
    const [h, p] = t.addr.split(':')
    const r = await probe(h, Number(p), buildVanilla(0))
    console.log(`  ${t.label} ${t.addr}: ${JSON.stringify(r)}`)
  }

  console.log('\n=== 3. 扩展 xe 请求 ===')
  for (const t of TARGETS) {
    const [h, p] = t.addr.split(':')
    const r = await probe(h, Number(p), buildExtended(0, 1))
    console.log(`  ${t.label} ${t.addr}: ${JSON.stringify(r)}`)
  }

  console.log('\n=== 4. 本地回环 UDP（排除本机防火墙） ===')
  const srv = dgram.createSocket('udp4')
  await new Promise((res) => srv.bind(0, '127.0.0.1', res))
  const lp = srv.address().port
  srv.on('message', (m, r) => srv.send(m, r.port, r.address))
  const echo = await probe('127.0.0.1', lp, Buffer.from('ping'))
  console.log(`  127.0.0.1:${lp} -> ${JSON.stringify(echo)}`)
  srv.close()

  console.log('\n=== 5. 直接对浏览器可达的 UDP 端口测试（NTP 123） ===')
  // NTP 请求：48 字节，首字节 0x1b
  const ntp = Buffer.alloc(48); ntp[0] = 0x1b
  for (const host of ['time.windows.com', 'pool.ntp.org']) {
    const r = await probe(host, 123, ntp, 2000)
    console.log(`  ${host}:123 -> ${JSON.stringify(r)}`)
  }
}

main().catch(e => { console.error(e); process.exitCode = 1 })
