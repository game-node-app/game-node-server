# Amazon Games client handoff

Server change: `add-amazon-connection`. The server adds connection type
`amazongames` (`authMode: "delegated_code"`) with the existing init/callback
lifecycle. Client UI implementation is outside this server change.

Implementation follows the pinned nile launcher contracts in
`src/sync/amazon/README.md` and `contract-evidence.md`. A controlled capture
confirmed that the final sign-in landing URL is `https://www.amazon.com/` (path
`/`) with `openid.oa2.authorization_code` in the query, and that the link
registers a device named "AGSLauncher for Windows" on the Amazon account.
Real-account validation of token lifetimes, entitlement payloads and the full
smoke (task 5.3) is still pending. Rollout remains pending that evidence.

## Additive API values

Regenerate the API wrapper from `server_swagger.json`. `amazongames` appears in:

- Connection type enums: `UserConnectionDto.type`, `OwnUserConnectionDto.type`,
  `FindAvailableConnectionsResponseDto.type`, `ConnectionCreateDto.type`.
- Importer source enums: the `source` path parameter of
  `POST /v1/importer/{source}/import`, `ImporterBatchStatusRequestDto.source`
  and `ImporterWatchNotification.source`.
- Notification provider enums: `NotificationConnectionTargetDto.provider`,
  `NotificationImporterTargetDto.provider` and
  `NotificationImportPreviewDto.provider`.

Display name "Amazon Games"; `iconName: "amazongames"` using the existing
`/v1/public/icons/amazongames.png` asset. Mapping category `AmazonAdg = 23`
already exists. Do not construct profile or store URLs from Amazon product IDs.
Manual linking through `POST /v1/connections` is rejected with HTTP 400 for
`amazongames`; onboarding only works through init/callback.

`GET /v1/connections` includes:

```json
{
    "type": "amazongames",
    "name": "amazongames",
    "iconName": "amazongames",
    "authMode": "delegated_code",
    "isImporterViable": true,
    "isImporterWatchViable": true,
    "isPlaytimeImportViable": false,
    "isAchievementImportViable": false
}
```

## Sign-in: init

Send an authenticated `POST /v1/connections/amazongames/auth/init`. The body is
optional; when present it uses the existing preferences shape:

```json
{
    "isAutoImportEnabled": false,
    "autoImportCollectionId": null
}
```

`autoImportCollectionId` must be a collection owned by the caller or the request
fails with HTTP 400. The response is:

```json
{
    "authorizationUrl": "https://amazon.com/ap/signin?<sign-in parameters>",
    "state": "<opaque GameNode state>"
}
```

Keep both values; the `state` is single use and expires after ten minutes. Do
not try to modify or rebuild `authorizationUrl`, and do not log the state or the
eventual pasted URL in analytics or crash reports. Amazon's sign-in page is the
only page the user needs to see.

## Paste the final URL (desktop and mobile)

1. Open `authorizationUrl` in the browser and sign in to Amazon. On mobile,
   open it in the system browser rather than an embedded web view: the final URL
   must stay visible in the address bar so it can be copied.
2. After sign-in the browser lands on `https://www.amazon.com/` (path `/`). Its
   query contains `openid.oa2.authorization_code`.
3. Desktop: copy the complete URL from the address bar before leaving the page.
   Mobile: tap or long-press the address bar, select the whole URL and copy it
   (or use the browser's Share → Copy action), then return to the app. If the
   browser hides the query string, open the link in the system browser or finish
   linking on a desktop; copy/paste of the full URL on mobile is the only
   unverified step.
4. Paste the complete `https://www.amazon.com/...` URL into the paste field. Do
   not extract just the code value, do not click or re-open the link expecting a
   different page, and do not ask the user for access or refresh tokens. The
   server never fetches the pasted URL.

Callback request shape (placeholders only):

```json
{
    "state": "<state returned by init>",
    "callbackParams": {
        "code": "https://www.amazon.com/?openid.oa2.authorization_code=<one-use authorization code>"
    }
}
```

Send this to `POST /v1/connections/amazongames/auth/callback`. The response is
the existing safe connection DTO; it contains no credentials:

```json
{
    "id": 123,
    "type": "amazongames",
    "profileUserId": "<GameNode user id>",
    "sourceUserId": "<Amazon account id>",
    "sourceUsername": "<Amazon display name>",
    "isAutoImportEnabled": false,
    "autoImportCollectionId": null,
    "autoImportCollection": null,
    "authStatus": "connected",
    "isImporterViable": true,
    "isImporterWatchViable": true,
    "isPlaytimeImportViable": false,
    "isAchievementImportViable": false
}
```

`sourceUsername` uses the Amazon display name when present and falls back to the
account id. Initial synchronization is scheduled by the server after linking.

### Error cases

- HTTP 400 when `callbackParams.code` is not a valid callback URL: non-HTTPS
  scheme, a host other than `amazon.com` or `www.amazon.com`, embedded URL
  credentials, a non-default port, or a missing, duplicated or blank
  `openid.oa2.authorization_code`. The pasted URL is rejected before any Amazon
  request.
- HTTP 400 when `state` is missing, expired, invalid or already consumed. HTTP
  403 when the state was issued for another user or another provider. In both
  cases nothing is sent to Amazon.
- HTTP 400 when Amazon rejects the authorization code, registration fails, the
  required tokens are missing or malformed, or the response has no account
  identity. The message is generic; the authorization code, PKCE verifier and
  tokens are never echoed or logged.
- A failed callback leaves an existing connection and its credentials unchanged.
  After any failure, start a new init; never reuse `state`.

## Registered device on the Amazon account

Each successful link registers a device named "AGSLauncher for Windows" on the
user's Amazon account, because the server signs in with the Amazon Games
launcher identity. Show this in the connection screen so users are not surprised.

To remove it, the user goes to Amazon account settings → "Manage Your Content
and Devices" → "Devices", selects the "AGSLauncher for Windows" entry created by
GameNode, and removes/deregisters it. Removing the device revokes that link;
imported library data stays until the user deletes it.

## Reconnect, disconnect and Prime Gaming

- Re-authentication: handle `authStatus: "reauth_required"` and
  `connection.reauth-required` notifications with `provider: "amazongames"`
  (display "Amazon Games"). Run init/callback again; the server replaces the
  stored credentials and resumes eligible synchronization. The new link
  registers a new device; the previous device is not reused or contacted.
- Disconnect: `DELETE /v1/connections/{id}` removes the connection and its
  encrypted credentials locally. No Amazon request is sent, so the registered
  device remains on the Amazon account until the user removes it as above.
  Reconnecting after disconnect registers another device.
- Prime Gaming: only games delivered to the Amazon Games launcher are imported.
  Prime Gaming keys claimed for other stores (GOG, Epic Games, etc.) and Amazon
  Luna titles do not appear in the Amazon library and are not imported.
- Importer: source `amazongames`, category `AmazonAdg` (23), PC platform `6`.
  Owned games that were never installed or launched are included. Automatic
  imports honor the destination collection and processed/ignored rules; unmapped
  products enter curation under `AmazonAdg` without a fabricated store URL.
- Playtime and achievements are not imported and must not be shown as available:
  both capability flags are `false`, and the server never fabricates playtime or
  achievement data from entitlements or sync results. Since Amazon Games has no
  playtime source, do not offer manual playtime submission for it.
