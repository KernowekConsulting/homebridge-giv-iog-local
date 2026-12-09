# GivHome 4.2.4-beta.9 validation

Owner authorised beta.9 build and publication on 9 December 2026. Publication remains conditional on passing source, native HAP, dependency audit and packed artifact checks.

The read-only observation query now requests preferences.isChargingDurationCapped on the selected device. Only ENABLED, DISABLED and NOT_APPLICABLE are retained; absent, null or unexpected values become UNKNOWN. No preference/control mutation was added. Auth still uses the existing token exchange.

New bonus qualification requires fresh ENABLED cap evidence in addition to the existing smart dispatch/status, positive timestamped EV power and supporting Home/Load checks. DISABLED does not imply allowance exhaustion; it prevents new qualification because remaining allowance is not authoritative or available. No estimated six-hour counter is used. This may miss legitimate cheap charging with the cap disabled or unsupported. Cheap Overnight remains independent.

Cap evidence expires after 150 seconds and is invalidated on poll failure. Initial confirmation, re-enabling after a detected change and recovery after a gap/failure require an EV measurement at or after the new enabled confirmation epoch. Changes between polls cannot be observed. No instantaneous billing guarantee is claimed.

Only version-2 qualification records with original cap proof may retain grace. A later disabled, missing or stale cap reading cannot create a new qualified half-hour, but an existing qualified half-hour can retain its configured bounded grace. Old beta.8 records require requalification. Emergency Stop still clears qualification.

Targeted tests cover both device kinds, unavailable/malformed cap modes, cap-on without charging, start and re-enable warm-up, stale gaps, rejected poll recovery, persisted evidence, grace limits and half-hour expiry. Existing lifecycle fixtures explicitly model cap-enabled charging. Solar Local Learning and developer-only experimental diagnostics remain unchanged from the published beta.8 tree.

No physical cap-toggle, IOG-only battery actuation or billing validation is claimed for this build. Tests use isolated fixtures; no inverter, charger, OCPP or production configuration commands are issued.
