# Amazon Games adapter contracts

Evidence, source line references and the remaining real-account checklist are in
[`contract-evidence.md`](../../../openspec/changes/add-amazon-connection/contract-evidence.md).
`fixtures/register-response.json` and `fixtures/refresh-response.json` are
redacted shapes captured from a real account on 2026-12-03; the other fixtures
are source-derived. See `fixtures/README.md`.

- The delegated sign-in follows the pinned nile client at
  [`5647d1532551895afc3c1ed85892e80d97abac70`](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py):
  OpenID 2.0 `checkid_setup` with the OAuth2 extension at
  `https://amazon.com/ap/signin`, PKCE `S256`, `openid.return_to` fixed to
  `https://www.amazon.com`, marketplace `ATVPDKIKX0DER`, and client ID
  `device:<ascii-hex(serial + "#A2UMVHOX7UP4V7")>`. The serial is 32 uppercase
  hex characters; nile uses `uuid1().hex.upper()`, this adapter uses 16 random
  bytes.
- The real probe landed at `https://www.amazon.com/` (path `/`, no port) with
  exactly one 24-character `openid.oa2.authorization_code`. The pasted final URL
  is never fetched. `parseAmazonCallbackUrl` accepts only `https` on
  `amazon.com` or `www.amazon.com`, without credentials or a nonstandard port,
  and exactly one nonempty, whitespace-free code of at most 2048 characters. The
  landing path stays unrestricted because only `/` was observed.
- Device registration posts to `https://api.amazon.com/auth/register`. The
  success payload is at `response.success`; bearer tokens are at
  `tokens.bearer.{access_token,refresh_token,expires_in}`, identity at
  `extensions.customer_info.user_id`, display name at
  `extensions.customer_info.given_name`, and the echoed serial at
  `extensions.device_info.device_serial_number`. The observed `expires_in` is the
  string `"3600"`; the refresh response uses a number, so the parser accepts
  either a finite positive number or a positive ASCII-digit string. It requires
  both tokens and a nonempty string account identity; display name, device info
  and the echoed serial are optional. `tokens.mac_dms` is present but unused.
- Refresh posts to `https://api.amazon.com/auth/token`; the observed 200 response
  has top-level `access_token`, numeric `expires_in: 3600`, a nested `response`
  block and no replacement refresh token. The parser preserves a replacement
  token if one is ever returned. A missing refresh token is terminal. The probe's
  fake-token 400 returned `error: "InvalidValue"` with an `error_description`
  naming `source_token`; the refresh helper treats that specific 400 shape,
  `invalid_grant`, and `InvalidToken` as terminal rejections. A truly
  revoked/expired grant body has not been captured, so that classification stays
  pending real-account confirmation; timeouts, 429, 5xx and other malformed
  replies must preserve stored credentials.
- Entitlements post to
  `https://gaming.amazon.com/api/distribution/entitlements` with
  `X-Amz-Target`, `x-amzn-token`,
  `UserAgent: com.amazon.agslauncher.win/3.0.9202.1`,
  `Content-Type: application/json` and `Content-Encoding: amz-1.0`. Pages are
  `{ entitlements, nextToken? }`; items are read from `product.id`,
  `product.title` and `product.productLine`. The empty probe account returned
  `{"entitlements": []}` with no `nextToken`.
  `nextToken` is followed until absent; a null or empty token is treated as
  absent and a malformed token is rejected. `amazonHardwareHash` is uppercase
  `SHA-256(serial)` and `AMAZON_ENTITLEMENTS_KEY_ID` is the pinned launcher key
  ID.
- Entitlements whose `product.productLine` is exactly
  `"Twitch:FuelEntitlement"` are excluded as non-game items, following Playnite's
  official Amazon Games plugin
  ([`JosefNemec/PlayniteExtensions`](https://github.com/JosefNemec/PlayniteExtensions/blob/886468f65724e6fd104f3a09847a17ba57cfb430/source/Libraries/AmazonGamesLibrary/AmazonGamesLibrary.cs)).
  An entitlement without `productLine`, or with any other value, stays a game.
- Product IDs are kept verbatim. Production IGDB `AmazonAdg` rows use
  `amzn1.adg.product.<uuid>`; no prefix or case normalization is applied. Live
  owned-product IDs and their IGDB equality are still pending.
- No new dependency or environment variable is required. Parsers throw
  `ProviderSyncError("incomplete", ...)` with a fixed message and no raw cause, so
  a callback code, PKCE verifier or token value cannot reach logs or responses.
  A populated entitlement page, its `nextToken` behavior, live product IDs,
  AmazonAdg equality and the true revoked-grant body remain pending a real
  account with games.
