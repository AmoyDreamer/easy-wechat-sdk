# Changelog

## 1.1.0

[Upgrade guide](./README.md#upgrading-from-102) · [Implementation changes](https://github.com/AmoyDreamer/easy-wechat-sdk/pull/1)

### Added

- Expose a numeric `error.errcode` when the SDK recognizes a WeChat error code. Network failures and other errors can omit this field.

### Fixed

- Reject failed credential requests before signing, including responses with missing tokens or tickets and invalid lifetimes.
- Isolate cached credentials by app ID and secret. Share concurrent refreshes for the same credentials and honor the token and ticket lifetimes independently.
- Discard the rejected access token on ticket errors `40001`, `40014` and `42001`. A later call can refresh it. A delayed rejection leaves a different token intact.
- Encode credential query parameters and stop logging request URLs and WeChat responses.

### Changed

- Replace `flexible-axios` and `secure-cache` with Node.js HTTPS and a private in-process cache. The package has no runtime dependencies. Deployments using Axios proxy defaults should verify their outbound route.
- Limit each credential request to 20 seconds and each response body to 64 KiB. Require HTTP 200 and do not follow redirects.
