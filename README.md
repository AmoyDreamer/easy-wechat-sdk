# easy-wechat-sdk

Create [WeChat JS-SDK](https://developers.weixin.qq.com/doc/service/guide/h5/jssdk.html) signatures on a Node.js server. This CommonJS package has no runtime dependencies.

## Install

```sh
npm install --save-exact easy-wechat-sdk@1.1.0
```

See [Upgrading from 1.0.2](#upgrading-from-102) for changes to error handling and proxy configuration.

## Sign a page

Configure the page's JS interface domain in WeChat. On the server, set `WECHAT_APP_ID` and `WECHAT_APP_SECRET` and replace the example origin below with your own. Check that the caller is allowed to request a signature for that page.

The SDK signs the URL exactly as supplied. Keep the scheme, host, path and query string, including the original encoding and parameter order. Remove the fragment starting at `#` before calling `getSignPackage`.

```js
const WeChatSDK = require('easy-wechat-sdk')
const { WECHAT_APP_ID, WECHAT_APP_SECRET } = process.env
if (!WECHAT_APP_ID || !WECHAT_APP_SECRET) {
    throw new Error('Missing WeChat credentials')
}
const sdk = new WeChatSDK(WECHAT_APP_ID, WECHAT_APP_SECRET)

async function getClientConfig(pageUrl) {
    const url = pageUrl.split('#')[0]
    const page = new URL(url)
    if (page.origin !== 'https://app.example.com' || page.username || page.password) {
        throw new Error('Unexpected page URL')
    }

    const { appId, timestamp, nonceStr, signature } = await sdk.getSignPackage(url)
    return { appId, timestamp, nonceStr, signature }
}
```

In your request handler, wrap `await getClientConfig(pageUrl)` in `try/catch`. On success, send those four fields to the page and pass them to `wx.config` with the required `jsApiList`. On failure, return a generic error and skip `wx.config`. Keep the app secret, access token and ticket on the server. Avoid logging URLs, credentials, raw responses or the SDK instance.

## Signature package

`getSignPackage(url)` returns a promise. The full server-side result contains six fields.

| Field | Meaning |
| --- | --- |
| `appId` | WeChat application ID |
| `timestamp` | Unix time in seconds |
| `url` | The string passed to `getSignPackage` |
| `nonceStr` | Nonce used for this signature |
| `jsapiTicket` | Temporary JS API ticket for server-side use only |
| `signature` | Page signature |

## Refresh and error handling

- Instances with the same app ID and secret share cached values and in-flight refreshes within one loaded copy of the module. Create a new instance when rotating the secret. Workers and hosts have separate caches.
- The access token and ticket expire independently. The SDK uses each `expires_in` in seconds, subtracts request time and refreshes 10% early, up to one minute. A missing lifetime allows the current request to finish without caching that credential.
- A failed request, WeChat error, missing token or ticket, or invalid lifetime rejects the promise before signing. WeChat errors can include a numeric `error.errcode`. Handle errors without a code too.
- If the ticket endpoint rejects an access token with code `40001`, `40014` or `42001`, the SDK discards that token if it is still cached. The current call rejects. A later call can refresh the token. Other ticket errors leave it cached.

## Upgrading from 1.0.2

The constructor, `getSignPackage(url)` and the six success fields are unchanged. Wrap the awaited call in `try/catch`. Earlier versions could return an unusable signature when WeChat did not supply a ticket. Version 1.1.0 rejects that request.

Credential requests now use Node's built-in `https` client and a private cache. They no longer inherit Axios defaults or use the host application's shared cache. If you rely on `HTTPS_PROXY` or `NO_PROXY`, check [Node's proxy settings](https://nodejs.org/api/http.html#built-in-proxy-support) for your runtime and verify the outbound route to `api.weixin.qq.com`.

The SDK accepts HTTP 200 JSON responses up to 64 KiB, does not follow redirects and applies a 20-second deadline to each request. A cold cache can require two successive requests.

See the [changelog](./CHANGELOG.md) for the full list of changes.

## Development

Use Node.js 24 for the test suite. Tests simulate WeChat responses and require no account or network access. The CommonJS package runs directly from source.

```sh
npm ci --ignore-scripts
npm test
npm pack --dry-run --ignore-scripts
```

[Access token documentation](https://developers.weixin.qq.com/doc/service/api/base/api_getaccesstoken.html) · [JS API ticket documentation](https://developers.weixin.qq.com/doc/service/api/webdev/jssdk/api_getticket.html) · [MIT license](./LICENSE)
