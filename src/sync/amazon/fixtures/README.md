# Amazon Games fixtures

`register-response.json` and `refresh-response.json` record the **shape captured
from a real Amazon account on 2026-12-03 with every value redacted**. No token,
account ID, name, serial, request ID or other live value is retained. The register
`expires_in` is the observed string `"3600"`; the refresh `expires_in` is the
observed number `3600`. `token_expires_in` is shown as a four-digit placeholder.
Fields this flow does not use (for example `age_classification`, `mac_dms`,
`secureSessionToken` and the nested refresh `response`) are retained with
placeholder values only.

The remaining shapes are source-derived or RFC-derived, not captured: the live
probe account owned no games, so no populated entitlement page was observed. Shapes follow the
pinned nile client (`nile/api/authorization.py`, `nile/api/library.py`); the Fuel
`productLine` value comes from Playnite's official Amazon Games plugin
(`JosefNemec/PlayniteExtensions` at
`886468f65724e6fd104f3a09847a17ba57cfb430`). Product IDs, titles and continuation
tokens are synthetic placeholders.

- `register-response.json`: device-registration envelope and identity/token paths
  (`response.success`, `tokens.bearer`, `tokens.mac_dms`,
  `extensions.customer_info`, `extensions.device_info.device_serial_number`).
- `refresh-response.json`: the observed refresh fields, including the top-level
  `response` object and no replacement refresh token.
- `invalid-refresh.json`: the RFC 6749 shape the implementation treats as terminal
  when returned as HTTP 400. It is **not** Amazon's observed body; the real probe
  returned a different `InvalidValue` shape recorded in `contract-evidence.md`,
  and a truly revoked grant remains pending.
- `entitlements-page.json`: a mixed synthetic page with two games and one
  `productLine: "Twitch:FuelEntitlement"` item. It exercises the parser's
  non-game exclusion; it is not a captured library.

See `../../../../openspec/changes/add-amazon-connection/contract-evidence.md`
for source line references and the checks that still need a populated account.
