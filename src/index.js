"use strict"
/**
 * @desc A simple library based on the WeChat API that supports getting permission signatures on Node.js.
 * @author Allen liu
 */
const crypto = require('crypto')
const https = require('https')
const cache = new Map()
const API = 'https://api.weixin.qq.com/cgi-bin/'
const pending = new Map()

// Credentials never pass through the host application's HTTP client or cache.
function readResponse(url) {
    let deadline
    return new Promise((resolve, reject) => {
        const req = https.get(url, res => {
            res.on('error', reject)
            res.on('aborted', () => reject(new Error('Incomplete response')))
            if (res.statusCode !== 200) {
                reject(new Error('Unexpected status'))
                res.destroy()
                return
            }

            const chunks = []
            let bytes = 0
            res.on('data', chunk => {
                bytes += chunk.length
                if (bytes > 65536) {
                    reject(new Error('Response too large'))
                    res.destroy()
                    return
                }
                chunks.push(chunk)
            })
            res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        })
        req.on('error', reject)
        deadline = setTimeout(() => {
            reject(new Error('Request timed out'))
            req.destroy()
        }, 20000)
    }).finally(() => clearTimeout(deadline))
}

function forgetCredential(key) {
    clearTimeout(cache.get(key).timer)
    cache.delete(key)
}

// Share a refresh across SDK instances for the same credentials in this process.
async function getCredential(key, load) {
    const cached = cache.get(key)
    if (cached) {
        if (cached.expiresAt > Date.now()) return cached.value
        forgetCredential(key)
    }
    if (pending.has(key)) return pending.get(key)

    const refresh = load()
    pending.set(key, refresh)
    try {
        return await refresh
    } finally {
        pending.delete(key)
    }
}

async function fetchCredential(key, url, field) {
    const started = Date.now()
    let data
    try {
        data = JSON.parse(await readResponse(url))
    } catch (error) {
        // HTTP errors can carry the entire request URL and the server response.
        throw new Error('easy-wechat-sdk: network error, please try again later.')
    }

    if (!data || typeof data !== 'object') {
        throw new Error('easy-wechat-sdk: invalid ' + field + ' response.')
    }
    const code = data.errcode
    const tokenWithoutCode = field === 'access_token' && code === undefined
    if (!tokenWithoutCode && code !== 0 && code !== '0') {
        const error = new Error('easy-wechat-sdk: WeChat rejected the ' + field + ' request.')
        // Keep the numeric error code only. Never propagate arbitrary provider text.
        if ((typeof code === 'number' || typeof code === 'string') && /^-?\d{1,6}$/.test(code)) {
            error.errcode = Number(code)
        }
        throw error
    }
    const value = data[field]
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error('easy-wechat-sdk: missing ' + field + ' in WeChat response.')
    }

    // A missing lifetime permits this call only. Refresh 10% early, up to one minute.
    if (data.expires_in !== undefined) {
        const seconds = data.expires_in
        const validType = typeof seconds === 'number' || (typeof seconds === 'string' && /^\d+$/.test(seconds))
        const ttl = validType ? Number(seconds) * 1000 : NaN
        const remaining = ttl - Math.max(0, Date.now() - started)
        if (!Number.isSafeInteger(ttl) || remaining <= 0) {
            throw new Error('easy-wechat-sdk: invalid ' + field + ' lifetime.')
        }
        const cacheTime = Math.min(remaining - Math.min(ttl / 10, 60000), 2147483647)
        if (cacheTime > 0) {
            const timer = setTimeout(() => cache.delete(key), cacheTime)
            timer.unref()
            cache.set(key, { value, timer, expiresAt: Date.now() + cacheTime })
        }
    }
    return value
}

class WeChatJSSDK {
    //Initialize WeChat-related account information
    constructor(appId, appSecret) {
        this._appId = appId
        this._appSecret = appSecret
        // Include secret rotation in the scope without putting raw credentials into cache keys.
        const scope = crypto.createHash('sha256').update(JSON.stringify([appId, appSecret])).digest('hex')
        this._cachePrefix = 'easy-wechat-sdk:' + scope + ':'
    }
    /**
     * @method Get sign packages
     * @param {String} url => The url of current page.(required)
     */
    async getSignPackage(url) {
        const jsapiTicket = await this.getJsapiTicket()
        const nonceStr = this.createNonceStr()
        const timeStamp = Math.floor((new Date()).getTime() / 1000)
        //Here the order of the parameters should be sorted in ascending order of the key value ASCII code
        const str = `jsapi_ticket=${jsapiTicket}&noncestr=${nonceStr}&timestamp=${timeStamp}&url=${url}`
        const signature = crypto.createHash('sha1').update(str).digest('hex')
        let data = {
            appId: this._appId,
            timestamp: timeStamp,
            url: url,
            nonceStr: nonceStr,
            jsapiTicket: jsapiTicket,
            signature: signature,
        }
        return data
    }
    /**
     * @method Get a JS-SDK permission ticket
     * @document https://developers.weixin.qq.com/doc/offiaccount/OA_Web_Apps/JS-SDK.html#62
     */
    async getJsapiTicket() {
        const key = this._cachePrefix + 'ticket'
        return getCredential(key, async () => {
            const token = await this.getAccessToken()
            const url = API + 'ticket/getticket?type=jsapi&access_token=' + encodeURIComponent(token)
            try {
                return await fetchCredential(key, url, 'ticket')
            } catch (error) {
                // A late ticket failure must not invalidate a newer token.
                const tokenKey = this._cachePrefix + 'access_token'
                const cached = cache.get(tokenKey)
                if (cached && cached.value === token && [40001, 40014, 42001].includes(error.errcode)) {
                    forgetCredential(tokenKey)
                }
                throw error
            }
        })
    }
    /**
     * @method Get Access Token
     * @document https://developers.weixin.qq.com/doc/offiaccount/Basic_Information/Get_access_token.html
     */
    async getAccessToken() {
        const key = this._cachePrefix + 'access_token'
        return getCredential(key, () => {
            const url = API + 'token?grant_type=client_credential&appid=' + encodeURIComponent(this._appId)
                + '&secret=' + encodeURIComponent(this._appSecret)
            return fetchCredential(key, url, 'access_token')
        })
    }
    /**
     * @method Get random string
     * @param {Number} length => The length of random string, default is 16.(optional)
     */
    createNonceStr(length = 16) {
        let chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
        let str = '', index
        for (let i = 0; i < length; i++) {
            index = Math.floor(Math.random() * chars.length)
            str += chars.charAt(index)
        }
        return str;
    }
}
module.exports = WeChatJSSDK
