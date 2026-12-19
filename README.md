# easy-wechat-sdk

Create [WeChat JS-SDK](https://developers.weixin.qq.com/doc/offiaccount/OA_Web_Apps/JS-SDK.html) signature packages on a Node.js server.

## Install

```sh
npm install easy-wechat-sdk
```

## Usage

Keep the app secret on the server. Use the URL of the page being signed.

```js
const WeChatSDK = require('easy-wechat-sdk')
const sdk = new WeChatSDK(process.env.WECHAT_APP_ID, process.env.WECHAT_APP_SECRET)

async function getClientConfig(url) {
    const { appId, timestamp, nonceStr, signature } = await sdk.getSignPackage(url)
    return { appId, timestamp, nonceStr, signature }
}
```

`getSignPackage(url)` resolves to an object with the following fields.

| Field | Meaning |
| --- | --- |
| `appId` | WeChat application ID |
| `timestamp` | Unix time in seconds |
| `url` | The supplied page URL |
| `nonceStr` | Nonce used for this signature |
| `jsapiTicket` | Temporary JS API ticket, retained for server-side compatibility |
| `signature` | Page signature |

Keep the full result private. Return only the client fields shown above and avoid logging request URLs, credentials or raw replies.

## Refresh and error handling

- Calls with the same app ID and secret share cached values and in-flight refreshes within one loaded SDK module. Different credentials use separate keys. Create a new SDK instance when rotating a secret.
- The access token and ticket expire independently. Each refresh uses the returned `expires_in` in seconds, allowing for request time and refreshing 10% early, up to one minute. A response without a lifetime can serve the current request but is never cached.
- The SDK rejects a failed request, a WeChat error, a missing credential or an invalid lifetime before signing. When available, a numeric WeChat error code is exposed as `error.errcode`. A subsequent call can retry a failed refresh.
- If the ticket endpoint rejects an access token with code `40001`, `40014` or `42001`, that call rejects. The next call obtains a replacement token. A late response cannot evict a different token. Other ticket errors leave the cached token intact.
- The SDK keeps a private cache in the Node.js process. Cleanup timers do not keep the process running. Separate workers or hosts need their own coordination.

## Upgrading from 1.0.2

Handle errors with `try/catch` around the awaited call. Older versions could resolve with a missing ticket. Never pass a failed result to the browser.

Credential requests use Node's built-in `https` client and no longer share Axios defaults or the application's cache. The SDK accepts HTTP 200 JSON responses up to 64 KiB, does not follow redirects and applies a 20-second deadline per request. If your deployment relies on Axios reading `HTTPS_PROXY` or `NO_PROXY`, verify that your Node HTTPS agent is configured for the required route before upgrading.

## Development

Use Node.js 24 for the test suite. The tests use simulated responses and require no account or network access. The CommonJS package runs directly from source.

```sh
npm ci --ignore-scripts
npm test
npm pack --dry-run
```

[Access token documentation](https://developers.weixin.qq.com/doc/offiaccount/Basic_Information/Get_access_token.html) · [JS API ticket documentation](https://developers.weixin.qq.com/doc/offiaccount/OA_Web_Apps/JS-SDK.html#62) · [MIT license](LICENSE)
