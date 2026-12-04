# Amazon Games contract evidence — task 1.1

Checked on 2026-12-03; a real-account probe was added the same day.

**Status: accepted (2026-12-03).** A second real account with a 341-title library
proved linking, pagination, refresh, curation and import. It also proved that
entitlement IDs do **not** equal IGDB `AmazonAdg` UIDs (see
[Smoke test](#real-account-smoke-test-2026-12-03--task-53)). The lead accepted
manual curation as the mapping path, so tasks 1.1 and 5.3 are done; the items
left open are listed in the [remaining checklist](#remaining-real-account-checklist).
No token, account ID, name, device serial or request ID is retained.

## Sources

- [`imLinguin/nile` at `5647d1532551895afc3c1ed85892e80d97abac70`](https://github.com/imLinguin/nile/tree/5647d1532551895afc3c1ed85892e80d97abac70):
  `nile/api/authorization.py`, `nile/api/library.py`, `nile/api/session.py`,
  `nile/constants.py`, `nile/utils/config.py` and `nile/cli.py`.
- [`JosefNemec/PlayniteExtensions` at `886468f65724e6fd104f3a09847a17ba57cfb430`](https://github.com/JosefNemec/PlayniteExtensions/tree/886468f65724e6fd104f3a09847a17ba57cfb430):
  `source/Libraries/AmazonGamesLibrary/AmazonGamesLibrary.cs` and
  `source/Libraries/AmazonGamesLibrary/Models/EntitlementsResponse.cs`.
- Real-account probe performed by the lead on 2026-12-03 with one account that
  owns no games. No credential values are recorded here.
- Production IGDB read performed by the lead on 2026-12-03 (read-only query;
  only public game UIDs and titles are recorded below): 693 rows in category
  `AmazonAdg` (23).

## Real-account probe (2026-12-03)

### Sign-in landing

The final URL was `https://www.amazon.com/` with path `/` and no nonstandard port.
Its query carried exactly one `openid.oa2.authorization_code`, 24 characters long.
Observed parameter names (values omitted) were:

`openid.assoc_handle`, `openid.claimed_id`, `openid.identity`, `openid.mode`,
`openid.ns`, `openid.op_endpoint`, `openid.response_nonce`, `openid.return_to`,
`openid.signed`, `openid.ns.pape`, `openid.pape.auth_policies`,
`openid.pape.auth_time`, `openid.sig`, `serial`, `openid.oa2.authorization_code`,
`openid.ns.oa2`.

No fragment was needed to read the code. The parser ignores every parameter except
the authorization code.

### Device registration

`POST https://api.amazon.com/auth/register` returned HTTP 200 with this redacted
shape:

- `response.success.extensions.device_info` contained `device_name`,
  `device_serial_number` (equal to the serial sent) and
  `device_type: "A2UMVHOX7UP4V7"`.
- `response.success.extensions.customer_info` contained `account_pool: "Amazon"`,
  a stable `user_id` of the form `amzn1.account.*` (42 characters), `home_region:
  "NA"`, `name` and `given_name`.
- `response.success.extensions.age_classification` was present.
- `response.success.tokens.bearer` contained `access_token`, `refresh_token` and
  **`expires_in: "3600"` (string, not number)**.
- `response.success.tokens.mac_dms` contained `device_private_key` and
  `adp_token`; this flow does not use them.
- `response.success.customer_id` equaled `customer_info.user_id`.
- The top-level `request_id` was present.

The registered launcher device was listed on the Amazon account after
registration; its name and serial are not retained here.

### Refresh

`POST https://api.amazon.com/auth/token` with a valid refresh token returned HTTP
200 with:

- top-level `access_token`, `secureSessionToken`, `age_classification`,
  `token_type: "bearer"`, **`expires_in: 3600` (number)** and `request_id`;
- `response.token_expires_in` as a four-digit string,
  `response.token_type: "bearer_token"` and `response.token`;
- **no `refresh_token`**.

The same endpoint with a deliberately fake refresh token returned HTTP 400 with
`error: "InvalidValue"`, `error_description` naming the invalid `source_token`
parameter, `response.error.code: "InvalidValue"`, `response.error.message` and
`request_id`. A truly expired or revoked token was **not** captured.

### Entitlements

`POST https://gaming.amazon.com/api/distribution/entitlements` returned HTTP 200
with `{"entitlements": []}` and no `nextToken`. The empty-page envelope and the
absence of a continuation field for a complete empty library are confirmed. No
populated page was observed.

## Real-account smoke test (2026-12-03) — task 5.3

Run against the local server (current branch build) with a second account that
owns 342 entitlements. Owned titles are not recorded. Values are redacted.

| Step | Outcome |
| --- | --- |
| Linking | `POST /v1/connections/amazongames/auth/callback` → 201; `sourceUserId` is `customer_info.user_id` (`amzn1.account.*`), which differs from the `openid.claimed_id` account in the landing URL. Flags: importer and importer-watch viable, playtime and achievements not. |
| Entitlements | 7 pages (50×6, then 42). Pages 1–6 carried a string `nextToken` of ~1.2k chars; the last page had no `nextToken` key. 342 entitlements, 341 unique `product.id` (dedup applied). |
| Non-game items | Every `product.productLine` was `Sonic:Game`; no `Twitch:FuelEntitlement` seen. |
| ID format | 237 `amzn1.adg.product.<lowercase-uuid>`; 104 bare lowercase UUIDs (older entitlements; the same value appears in `product.productDetail.details.legacyProductIds`). |
| IGDB equality | **No match.** No field of any entitlement equals any of the 693 IGDB `AmazonAdg` UIDs. Every one of 30+ same-title pairs (entitlement vs IGDB) has a different ID. |
| Curation | All 341 titles registered as unmapped with the owner and entitlement title, visible in `GET /v1/game/external/unmapped`. Mapping one via `POST /v1/game/external` deactivates its unmapped row. |
| Manual import | After curating 3 titles, the importer listed them; importing 1 gave `importedCount: 1`, status `planned`, platform PC (`6`). |
| Automatic import | With auto-import into a collection, the scheduled run (discovery stage only) imported the other 2 into the collection on PC; outcome `complete`, no playtime stage. Amazon has no playtime, so every title is never-launched from the server's view. |
| Token refresh | With the access token forced expired, the run refreshed it (new expiry +3600 s). Refresh again returned no `refresh_token`; the preserved one still refreshed (HTTP 200). |
| Migration / env | None added on the branch. |

Not run: reconnect, disconnect, and a revoked-grant capture (see checklist).
These paths are covered by unit and integration tests only.

Other entitlement fields observed: `__type`, `channelId` (221/342), `entitlementDateFromEpoch`,
`id`, `lastModifiedDate`, `signature`, `state` (`LIVE`), and `product.{asinVersion,description,
domainId,id,productDetail,productLine,sku,title,vendorId}`.

## Findings by contract

### Sign-in landing URL

| Item | Evidence | Status |
| --- | --- | --- |
| Sign-in start URL | `https://amazon.com/ap/signin` in [authorization.py#L52-L53](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L52-L53) | Source-confirmed |
| Scheme and host | `openid.return_to` is `https://www.amazon.com` in [authorization.py#L67](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L67); the sign-in host is `amazon.com` | Source-confirmed for both hosts |
| Landing path and port | `https://www.amazon.com/`, path `/`, no port | **Confirmed by real probe** |
| Code parameter | `openid.oa2.authorization_code`, read with `parse_qs` in [authorization.py#L191-L199](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L191-L199) | Source-confirmed; one 24-character value observed |
| Other landing query fields | Full observed name list above; nile does not read them | Observed; parser ignores them |
| Code format and length | 24 non-whitespace characters observed | Parser accepts up to 2048; no normalization |

The parser accepts `amazon.com` and `www.amazon.com` because the sign-in start
uses the first and `return_to` uses the second. It deliberately does not accept
other Amazon marketplaces, subdomains, credentials, non-default ports or a
non-HTTPS scheme, and it never fetches the pasted URL. The landing path stays
unrestricted because only `/` was observed.

### Device registration

Request: `POST https://api.amazon.com/auth/register` with `auth_data` and
`registration_data` in [authorization.py#L75-L107](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L75-L107).
The launcher values are `client_domain: "DeviceLegacy"`, `code_algorithm:
"SHA-256"`, app name `AGSLauncher for Windows`, app version `1.0.0`, device
model `Windows`, OS `10.0.19044.0`, and device type `A2UMVHOX7UP4V7`; it requests
the `customer_info` and `device_info` extensions and `bearer`/`mac_dms` tokens.

| Field | Evidence | Status |
| --- | --- | --- |
| Success envelope | `res_json["response"]["success"]` in [authorization.py#L112](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L112) | Source-confirmed; real probe confirmed |
| Stable account ID | `extensions.customer_info.user_id` in [authorization.py#L115-L116](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L115-L116), used as the account key | Real probe: `amzn1.account.*`, 42 characters; equals `customer_id` |
| Display name | `extensions.customer_info.given_name` at the same lines; `name` is also present | Real probe confirmed |
| Access token | `tokens.bearer.access_token` read in [authorization.py#L180-L184](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L180-L184) | Real probe confirmed |
| Refresh token | `tokens.bearer.refresh_token` read in [authorization.py#L137](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L137) | Real probe confirmed |
| Expiry | `tokens.bearer.expires_in`, converted with `int()` in [authorization.py#L171-L178](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L171-L178) | Real probe: string `"3600"`; parser accepts a positive number or ASCII-digit string |
| Echoed device serial | `extensions.device_info.device_serial_number` read in [library.py#L86-L92](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/library.py#L86-L92) | Real probe: present and equal to the serial sent |
| Device details | `extensions.device_info.device_name` and `device_type` | Real probe confirmed; `device_type` is `A2UMVHOX7UP4V7` |
| Account device listing | The registered launcher device was listed on the account after registration | Confirmed by real probe |
| `mac_dms` tokens | `tokens.mac_dms` | Present; unused by this change |
| Failure envelope | nile only checks `response.ok` and prints the body | **Pending** if a specific error shape is needed |

The real probe confirms both token paths, a finite positive expiry, a stable
account ID, the display name, the device detail object and the serial echo. The
register fixture records this shape with every value redacted. The parser
requires both bearer tokens, a finite positive `expires_in` and a nonempty string
`user_id`; it rejects the response if any are missing or malformed. Display name,
device info and the echoed serial are optional in the parser.

### Refresh and token lifetimes

`POST https://api.amazon.com/auth/token` with `source_token` (the refresh token),
`source_token_type: "refresh_token"`, `requested_token_type: "access_token"`,
`app_name: "AGSLauncher for Windows"` and `app_version: "1.0.0"` in
[authorization.py#L128-L147](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L128-L147).

- The successful real response read only top-level `access_token` and
  `expires_in` (matching [authorization.py#L157-L160](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L157-L160)),
  plus the extra `secureSessionToken`, `age_classification`, `response` and
  `token_type` fields shown above. The existing refresh token is preserved
  because none is returned.
- `expires_in` was the number `3600` in refresh and the string `"3600"` in
  registration. Both mean 3600 seconds. The parser accepts either a finite
  positive number or a positive ASCII-digit string and converts to a number.
- No refresh-token rotation was observed.
- Both observed lifetimes were 3600 seconds for this account. The implementation
  still uses the returned value rather than assuming that lifetime.

### Invalid-grant response

nile does not inspect the refresh error body: it logs and returns `None` for any
non-OK response in [authorization.py#L153-L155](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/authorization.py#L153-L155).

The real probe's fake-token request returned HTTP 400 `error: "InvalidValue"` with
`response.error.code: "InvalidValue"` and an `error_description` about the invalid
`source_token` parameter. That is **not** an RFC 6749 invalid-grant body, and a
truly expired/revoked token was not captured.

Implementation decision, still pending confirmation against a revoked grant:

- A **missing refresh token** is terminal.
- HTTP **400** whose body has `error`/`response.error.code` equal to
  `"invalid_grant"` or `"InvalidToken"` is terminal (`reauth_required`).
- The observed `"InvalidValue"` 400 is terminal only when the body's
  `error_description` or `response.error.message` names `source_token`.
- Every other status or body (including 401/403, 429, 5xx, timeouts and other
  malformed bodies) preserves credentials and remains retryable.

`fixtures/invalid-refresh.json` records only the RFC shape. It is **not** the
probe's observed body and must not be presented as Amazon's revoked-grant
response.

### Entitlement page

Request: `POST https://gaming.amazon.com/api/distribution/entitlements` with
`X-Amz-Target: com.amazon.animusdistributionservice.entitlement.AnimusEntitlementsService.GetEntitlements`,
`x-amzn-token` (the bearer access token), `UserAgent:
com.amazon.agslauncher.win/3.0.9202.1`, `Content-Type: application/json` and
`Content-Encoding: amz-1.0` in [library.py#L18-L51](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/library.py#L18-L51).
The session default `User-Agent: AGSLauncher/1.0.0` in
[session.py#L10-L12](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/session.py#L10-L12)
is supplemented by the per-request, unhyphenated `UserAgent` header that the
adapter keeps.

Body: `Operation: "GetEntitlements"`, `clientId: "Sonic"`, `nextToken`,
`maxResults: 50`, `productIdFilter: null`, pinned `keyId:
"d5dc8b8b-86c8-4fc4-ae93-18c0def5314d"` and `hardwareHash =
SHA-256(serial).hex().upper()` in [library.py#L54-L66](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/library.py#L54-L66).

- Page envelope: top-level `entitlements` array and optional `nextToken` in
  [library.py#L120-L130](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/library.py#L120-L130).
- A real empty account returned exactly `{"entitlements": []}` with no
  `nextToken`; the empty-page envelope is confirmed.
- Pagination follows `nextToken` while the key is present; nile has no cycle
  detection, page cap or deadline. A missing key ends the loop.
- Items are read only via `product.id` and `product.title` in nile; Playnite's
  model also reads `product.productLine`, and its launcher implementation skips
  Fuel items. Deduplication is by `product.id` in
  [library.py#L136-L140](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/library.py#L136-L140).
- `syncPoint` exists but this change requests full snapshots
  (`syncPoint: null`) and does not depend on incremental behavior.
- A populated page, a nonempty `nextToken`, the last-page marker and any other
  item fields are **pending**.

### Product ID format and IGDB `AmazonAdg`

- nile treats entitlement `product.id` as the ADG product ID (deduplication at
  [library.py#L136-L140](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/library.py#L136-L140);
  ADG product IDs also appear as `adgProductIds` in
  [library.py#L201-L222](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/library.py#L201-L222)
  and `adgGoodId` in
  [library.py#L172-L184](https://github.com/imLinguin/nile/blob/5647d1532551895afc3c1ed85892e80d97abac70/nile/api/library.py#L172-L184)).
- Production IGDB read: 693 `AmazonAdg` rows; 678 use
  `amzn1.adg.product.<lowercase-uuid>` and 15 use `amzn1.luna.product.<uuid>`.
  Known rows include:
  - DIRT 5 — `amzn1.adg.product.a622634a-9508-4da5-a8a7-e3a1b7c90113`
  - Yakuza 0 — `amzn1.adg.product.b294bce3-2902-491d-a06a-9a5d2e617e5e`
  - Sonic Mania Plus — `amzn1.adg.product.1d5d7573-07ef-44a8-a83e-6185f80c7065`
- Conclusion: IGDB uses the exact `amzn1.adg.product.<uuid>` representation and
  the implementation must match `product.id` verbatim, with **no prefix or case
  normalization**. The 15 `amzn1.luna.product.*` rows are unrelated to Amazon
  Games and must not be normalized into ADG IDs.
- **Disproved by the smoke test:** real entitlement `product.id` values do not
  equal IGDB UIDs for the same titles, and some are bare UUIDs. Matching stays
  verbatim; unmatched titles go to curation, which the lead maps by a daily
  name/store job. Accepted as the mapping path on 2026-12-03.

### Non-game entitlements

nile does not filter non-game items. Playnite's official Amazon Games plugin
skips entitlements whose `product.productLine` is exactly
`"Twitch:FuelEntitlement"` in
[AmazonGamesLibrary.cs](https://github.com/JosefNemec/PlayniteExtensions/blob/886468f65724e6fd104f3a09847a17ba57cfb430/source/Libraries/AmazonGamesLibrary/AmazonGamesLibrary.cs).
Its entitlement model also lists `channelId`, `id`,
`product.{asin,asinVersion,id,productDetail,productLine,sku,title,type,vendorId}`
and `state`.

The parser excludes only the exact `Twitch:FuelEntitlement` value; an entitlement
without `productLine`, or with any other value, stays a game. This field was not
observed in a live response because the probe library was empty, so the exclusion
is **source-evidenced, not live-confirmed**.

## Implementation decisions and remaining assumptions

Reviewers can see exactly what is assumed and what task 5.3 must confirm:

1. Callback host may be `amazon.com` or `www.amazon.com`; the observed path `/`
   is not enforced; scheme, credentials, port and code count/length are enforced.
2. Registration requires `response.success`, both bearer tokens, a finite positive
   `expires_in` (number or positive ASCII-digit string) and nonempty
   `customer_info.user_id`; display name and the serial echo are optional.
3. Refresh requires top-level `access_token` and a finite positive `expires_in`
   (number or positive ASCII-digit string); a replacement `refresh_token` is
   preserved only if returned.
4. A missing refresh token, HTTP 400 `invalid_grant`/`InvalidToken`, or the
   observed `InvalidValue` 400 naming `source_token` is terminal; everything else
   is retryable. A truly revoked-token body remains pending.
5. Entitlement pages require a top-level `entitlements` array and valid
   non-whitespace string `product.id`s; `product.title` is optional; an
   empty/`null` `nextToken` is absent and a malformed token is rejected.
6. Only `product.productLine === "Twitch:FuelEntitlement"` is excluded; no other
   non-game field and no product-ID normalization is assumed.

## Fixtures

`src/sync/amazon/fixtures/` contains `register-response.json`,
`refresh-response.json`, `invalid-refresh.json` and `entitlements-page.json`.
`register-response.json` and `refresh-response.json` record the real probe's shape
with every value redacted; the register `expires_in` string and refresh number
are preserved. `entitlements-page.json` is a synthetic mixed page used to test
the Fuel exclusion, not a capture. `invalid-refresh.json` remains the RFC 6749
shape; it is not the probe's `InvalidValue` response. See the fixture README.

## Remaining real-account checklist

- [x] Product IDs vs IGDB `AmazonAdg` UIDs: they differ; curation is the mapping path.
- [x] Populated pages, nonempty `nextToken`, last-page marker (absent key), no repeated token.
- [x] Refresh never returned a replacement refresh token (two refreshes).
- [ ] A definitive invalid-grant response from a revoked refresh token. The
      terminal classification stays as implemented until captured.
- [ ] A live `Twitch:FuelEntitlement` item (none in either library).
- [ ] Reconnect and disconnect against the real account (test-covered only).
- [ ] The registration failure envelope, if a specific error shape is needed.
