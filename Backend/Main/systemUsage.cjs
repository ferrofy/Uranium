const os = require('node:os')

function createSystemUsage(source = os, clock = Date.now) {
  let previous
  let sampledAt = -Infinity
  let last
  return function sample() {
    const now = clock()
    if (now >= sampledAt && now - sampledAt < 750) return last
    let total = 0
    let idle = 0
    for (const { times } of source.cpus()) {
      total += times.user + times.nice + times.sys + times.irq + times.idle
      idle += times.idle
    }
    const pct = (used, capacity) => capacity > 0 ? Math.max(0, Math.min(100, Math.round(used * 100 / capacity))) : null
    const delta = previous ? total - previous.total : 0
    const cpu = previous ? pct(delta - (idle - previous.idle), delta) : null
    previous = { total, idle }
    const bytes = source.totalmem()
    const used = bytes - source.freemem()
    sampledAt = now
    last = { cpu, ram: pct(used, bytes), used, total: bytes }
    return last
  }
}

module.exports = { createSystemUsage }
