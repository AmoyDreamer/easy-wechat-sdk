'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { inspect } = require('node:util')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const https = require('node:https')
const WeChatSDK = require(process.env.WECHAT_ENTRY || '..')

const page = 'https://app.example.invalid/menu?a=1'
const secret = 'dummy-secret'
const token = 'dummy-token'
const ticket = 'dummy-ticket'
const tokenReply = { access_token: token, expires_in: 3600 }
const ticketReply = { errcode: 0, ticket, expires_in: 7200 }

// Keep the real response reader. Intercept only the external network boundary.
function intercept(t, reply) {
    return t.mock.method(https, 'get', (url, onResponse) => {
        const req = new EventEmitter()
        req.destroy = t.mock.fn()
        const res = new PassThrough()
        res.statusCode = 200
        Promise.resolve()
            .then(() => reply(new URL(url), res, () => onResponse(res)))
            .catch(error => req.emit('error', error))
        return req
    })
}

function setup(t, respond) {
    const calls = []
    const logs = []
    for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
        t.mock.method(console, method, (...args) => logs.push(inspect(args)))
    }
    intercept(t, async ({ pathname, searchParams }, res, send) => {
        const kind = pathname.endsWith('/token') ? 'token' : 'ticket'
        calls.push(kind)
        const data = await respond(kind, searchParams)
        send()
        res.end(JSON.stringify(data))
    })
    function checkPrivate(error) {
        const output = logs.join('\n') + inspect(error, { showHidden: true })
        for (const value of [secret, token, ticket]) {
            assert.ok(!output.includes(value), 'Credential appeared in logs or an error')
        }
    }
    return { client: new WeChatSDK('app-a', secret + t.name), calls, checkPrivate }
}

test('keeps the signature package contract without logging the ticket, token or secret', async t => {
    const { client, calls, checkPrivate } = setup(t, kind => kind === 'token' ? tokenReply : ticketReply)
    const result = await client.getSignPackage(page)
    checkPrivate()
    assert.deepEqual(Object.keys(result).sort(), ['appId', 'jsapiTicket', 'nonceStr', 'signature', 'timestamp', 'url'])
    assert.equal(result.appId, 'app-a')
    assert.equal(result.url, page)
    assert.equal(result.jsapiTicket, ticket)
    assert.match(result.nonceStr, /^[a-zA-Z0-9]{16}$/)
    assert.match(result.signature, /^[0-9a-f]{40}$/)
    assert.ok(Number.isInteger(result.timestamp))
    assert.deepEqual(calls, ['token', 'ticket'])
})

for (const stage of ['token', 'ticket']) {
    for (const type of ['network', 'business', 'malformed']) {
        test(stage + ' ' + type + ' error stops signing, reveals no credentials and allows retry', async t => {
            let failing = true
            const { client, calls, checkPrivate } = setup(t, kind => {
                if (failing && stage === kind) {
                    const detail = [secret, token, ticket].join(' ')
                    if (type === 'network') throw new Error(detail)
                    if (type === 'business') return { errcode: 40001, errmsg: detail, ticket, access_token: token }
                    return stage === 'token' ? null : { errcode: 0, ticket: '  ' }
                }
                return kind === 'token' ? tokenReply : ticketReply
            })
            const nonce = t.mock.method(client, 'createNonceStr')
            await assert.rejects(client.getSignPackage(page), error => {
                checkPrivate(error)
                assert.ok(error instanceof Error)
                if (type === 'business') assert.equal(error.errcode, 40001)
                return true
            })
            assert.equal(nonce.mock.callCount(), 0)
            assert.deepEqual(calls, stage === 'token' ? ['token'] : ['token', 'ticket'])
            failing = false
            assert.equal((await client.getSignPackage(page)).jsapiTicket, ticket)
            checkPrivate()
        })
    }
}

test('isolates accounts and secret rotations and handles query characters', async t => {
    const { calls, checkPrivate } = setup(t, (kind, params) => {
        if (kind === 'token') return { access_token: params.get('appid') + '+' + params.get('secret'), expires_in: 3600 }
        return { errcode: 0, ticket: 'ticket:' + params.get('access_token'), expires_in: 3600 }
    })
    const a = new WeChatSDK('a+b', 'a&b')
    const b = new WeChatSDK('b', 'second')
    assert.equal(await a.getJsapiTicket(), 'ticket:a+b+a&b')
    assert.equal(await b.getJsapiTicket(), 'ticket:b+second')
    assert.equal(await a.getAccessToken(), 'a+b+a&b')
    assert.equal(await b.getAccessToken(), 'b+second')
    assert.equal(await new WeChatSDK('b', 'changed').getJsapiTicket(), 'ticket:b+changed')
    assert.deepEqual(calls, ['token', 'ticket', 'token', 'ticket', 'token', 'ticket'])
    checkPrivate()
})

test('ten cold callers share one token request and one ticket request across instances', async t => {
    const { calls } = setup(t, kind => kind === 'token' ? tokenReply : ticketReply)
    const results = await Promise.all(Array.from({ length: 10 }, () => new WeChatSDK('a', secret).getJsapiTicket()))
    assert.deepEqual(results, Array(10).fill(ticket))
    assert.deepEqual(calls, ['token', 'ticket'])
})

test('one failed refresh rejects all waiters, then the next call can succeed', async t => {
    let fail = true
    const { client, calls } = setup(t, kind => {
        if (fail) return { errcode: 40001 }
        return kind === 'token' ? tokenReply : ticketReply
    })
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => client.getJsapiTicket()))
    assert.ok(results.every(result => result.status === 'rejected'))
    assert.deepEqual(calls, ['token'])
    fail = false
    assert.equal(await client.getJsapiTicket(), ticket)
    assert.deepEqual(calls, ['token', 'token', 'ticket'])
})

test('refreshes token and ticket independently before each reported expiry', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
    const { client, calls } = setup(t, kind => kind === 'token'
        ? { ...tokenReply, expires_in: 100 }
        : { ...ticketReply, expires_in: 20 })
    await client.getJsapiTicket()
    t.mock.timers.tick(17000)
    await client.getJsapiTicket()
    assert.deepEqual(calls, ['token', 'ticket'])
    t.mock.timers.tick(2000)
    await client.getJsapiTicket()
    assert.deepEqual(calls, ['token', 'ticket', 'ticket'])
    t.mock.timers.tick(72000)
    await client.getJsapiTicket()
    assert.deepEqual(calls, ['token', 'ticket', 'ticket', 'token', 'ticket'])
})

test('never assumes a fixed lifetime for replies that omit expires_in', async t => {
    const { client, calls } = setup(t, kind => kind === 'token' ? { access_token: token } : { errcode: 0, ticket })
    assert.equal(await client.getJsapiTicket(), ticket)
    assert.equal(await client.getJsapiTicket(), ticket)
    assert.deepEqual(calls, ['token', 'ticket', 'token', 'ticket'])
})

test('untrusted provider text in an error code never reaches the caller', async t => {
    const { client, checkPrivate } = setup(t, () => ({ errcode: secret, errmsg: token }))
    await assert.rejects(client.getAccessToken(), error => {
        checkPrivate(error)
        assert.equal(error.errcode, undefined)
        return true
    })
})

test('an expired response cannot be used or cached even if its value is present', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 })
    let slow = true
    const { client, calls } = setup(t, kind => {
        if (kind === 'ticket') return ticketReply
        if (slow) t.mock.timers.tick(2000)
        return { access_token: token, expires_in: 1 }
    })
    await assert.rejects(client.getSignPackage(page), /lifetime/)
    assert.deepEqual(calls, ['token'])
    slow = false
    assert.equal(await client.getJsapiTicket(), ticket)
    assert.deepEqual(calls, ['token', 'token', 'ticket'])
})

test('long-lived responses refresh at most one minute early', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
    const { client, calls } = setup(t, () => tokenReply)
    await client.getAccessToken()
    t.mock.timers.tick(3539000)
    await client.getAccessToken()
    assert.deepEqual(calls, ['token'])
    t.mock.timers.tick(2000)
    await client.getAccessToken()
    assert.deepEqual(calls, ['token', 'token'])
})

test('rejects malformed expiry instead of assuming a useful lifetime', async t => {
    const { client } = setup(t, () => ({ access_token: token, expires_in: true }))
    await assert.rejects(client.getAccessToken(), /lifetime/)
})

for (const errcode of [40001, 40014, '42001']) {
    test('ticket error ' + errcode + ' evicts only the rejected token and coalesces the next refresh', async t => {
        let issues = 0
        const { client, calls } = setup(t, (kind, params) => {
            if (kind === 'token') {
                if (params.get('appid') === 'other') return { ...tokenReply, access_token: 'separate' }
                return { ...tokenReply, access_token: ++issues === 1 ? 'old' : 'fresh' }
            }
            return params.get('access_token') === 'fresh' ? ticketReply : { errcode }
        })
        const other = new WeChatSDK('other', secret + t.name)
        assert.equal(await other.getAccessToken(), 'separate')
        await assert.rejects(client.getSignPackage(page), { errcode: Number(errcode) })
        assert.deepEqual(calls, ['token', 'token', 'ticket'])
        const tickets = await Promise.all(Array.from({ length: 10 }, () => client.getJsapiTicket()))
        assert.deepEqual(tickets, Array(10).fill(ticket))
        assert.equal(await other.getAccessToken(), 'separate')
        assert.deepEqual(calls, ['token', 'token', 'ticket', 'token', 'ticket'])
    })
}

test('ordinary ticket errors leave the cached token available', async t => {
    const { client, calls } = setup(t, kind => kind === 'token' ? tokenReply : { errcode: 45009 })
    await assert.rejects(client.getJsapiTicket(), { errcode: 45009 })
    assert.equal(await client.getAccessToken(), token)
    assert.deepEqual(calls, ['token', 'ticket'])
})

test('a late rejection cannot evict a replacement access token', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
    let issues = 0
    let finish
    const { client, calls } = setup(t, kind => {
        if (kind === 'ticket') return new Promise(resolve => { finish = resolve })
        return { access_token: ++issues === 1 ? 'old' : 'fresh', expires_in: 10 }
    })
    const pending = client.getJsapiTicket()
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(9500)
    assert.equal(await client.getAccessToken(), 'fresh')
    finish({ errcode: 40014 })
    await assert.rejects(pending, { errcode: 40014 })
    assert.equal(await client.getAccessToken(), 'fresh')
    assert.deepEqual(calls, ['token', 'ticket', 'token'])
})

test('requests only the two WeChat endpoints, without shared client headers', async t => {
    const get = intercept(t, (url, res, send) => {
        send()
        res.end(JSON.stringify(url.pathname.endsWith('/token') ? tokenReply : ticketReply))
    })
    await new WeChatSDK('app', t.name).getJsapiTicket()
    const requests = get.mock.calls.map(call => call.arguments)
    assert.deepEqual(requests.map(([url]) => new URL(url).origin + new URL(url).pathname), [
        'https://api.weixin.qq.com/cgi-bin/token',
        'https://api.weixin.qq.com/cgi-bin/ticket/getticket'
    ])
    assert.ok(requests.every(([, callback]) => typeof callback === 'function'))
})

for (const failure of ['redirect', 'malformed JSON', 'oversized body', 'stream error', 'aborted body']) {
    test(failure + ' fails closed and never returns response details', async t => {
        const get = intercept(t, (url, res, send) => {
            if (failure === 'redirect') res.statusCode = 302
            send()
            if (failure === 'malformed JSON') return res.end(secret)
            if (failure === 'stream error') return res.destroy(new Error(secret))
            if (failure === 'aborted body') return res.emit('aborted')
            if (failure === 'oversized body') res.write(' '.repeat(65537))
            res.end(JSON.stringify(tokenReply))
        })
        await assert.rejects(new WeChatSDK('app', t.name).getAccessToken(), error => {
            assert.match(error.message, /network error/)
            assert.ok(!inspect(error, { showHidden: true }).includes(secret))
            return true
        })
        assert.equal(get.mock.callCount(), 1)
    })
}

test('a stalled response is destroyed after 20 seconds and releases waiting callers', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const get = intercept(t, (url, res, send) => send())
    const client = new WeChatSDK('app', t.name)
    const attempts = [client.getAccessToken(), client.getAccessToken()]
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(20000)
    await Promise.all(attempts.map(call => assert.rejects(call, /network error/)))
    assert.equal(get.mock.callCount(), 1)
    assert.equal(get.mock.calls[0].result.destroy.mock.callCount(), 1)
})

test('successful credentials do not keep a short-lived Node process running', async t => {
    const timers = () => process.getActiveResourcesInfo().filter(type => type === 'Timeout').length
    const before = timers()
    const { client } = setup(t, kind => kind === 'token' ? tokenReply : ticketReply)
    await client.getJsapiTicket()
    assert.equal(timers(), before)
})
