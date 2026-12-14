# Odesa Live DTEK address bridge

Minimal address-to-group lookup for the Odesa Live app. Accepts explicit user requests from the app origin, forwards the street and building to the DTEK Odesa public form, returns only validated group identifiers, and does not store addresses. This service is independent, unofficial, rate limited, and may become unavailable if the operator changes access.

Source: https://www.dtek-oem.com.ua/ua/shutdowns

## Civil notices
`/alerts` reads only the municipal public channels warningodesa and odesacityofficial, named by the city in its public reports. Only exact administrative air-alert/all-clear notices are normalized, separately by scope. No raw text, inferred current safety, tactical data, target proximity or location collection. Public channel availability and freshness are not guaranteed.
