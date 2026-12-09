# Unreleased Octopus diagnostics follow-up

Requested 9 December 2026 after reviewing beta.8 evidence. This is source work for the next build, not beta.9, not a replacement beta.8 artifact and not a Pi hot patch. Published tag/package and the version-scoped beta.8 qualification record remain unchanged. The source runtime digest therefore deliberately differs from the published qualification digest; the next release must receive its own validation record.

Each request receives a bounded process-local sequence number plus its start timestamp. Response and failure records share them; count unique requests rather than both events as separate failures. HTTP status and failureKind distinguish transport, response-json, http, graphql, invalid-errors and missing-data failures. The generic outward exception remains unchanged. No retries or additional requests are introduced.

Response fieldState records missing/null/type states for devices, dispatches, and up to three device status/power structures. Selected-device matching is a boolean, never an ID. Errors include at most eight whitelisted Kraken codes and twelve path segments per error; numeric array positions become [] and unknown segments become [redacted]. No raw supplier error text, locations, variable values, account identifiers, device IDs, headers, tokens or credentials are recorded. Field/type presence is diagnostic evidence, not permission to use a partial response.

Supplier GraphQL errors remain refused even where data is present. Missing or null values are not replaced with zero, stale evidence is not made fresh, and no charging or grace rules are relaxed. Existing decoded measurement records retain power and measurement timestamps separately.

Flight Recorder classifies successful structured Kraken records using their outcome/error count, rather than matching the word error inside errorCount or errorCodes. Explicit error-level messages and genuine rejected responses remain errors.

Tests cover redaction, bounded malformed responses, null/missing distinction, response correlation, unchanged successful payloads, continued rejection of partial responses, separate failure categories and recorder severity.
