# GivHome 4.2.5 release validation

The project owner authorised publication as 4.2.5 on 9 December 2026. This follows a live 4.2.4 session in which Home/Load freshness delayed activation and AIO charging continued for approximately 40 seconds after a qualified half-hour ended. These are observations of the previous build, not physical validation of this correction. Actual supplier billing remains pending.

## Changes

Fresh direct-inverter Home/Load telemetry now requests coalesced IOG reconciliation immediately, using its original acquisition timestamp. Supplier polling also awaits its requested reconciliation. New control decisions retain the existing cap, smart-control status, dispatch type, EV power, measurement time, Home/Load corroboration, configuration, Emergency Stop and ownership gates. No new telemetry source or relaxed freshness threshold is introduced. The default supplier polling interval remains 120 seconds and saved intervals are preserved.

Owned IOG charging receives a dedicated timer at the qualification end minus 30 seconds. It uses the existing serialized transport, identity checks, complete ownership preflight, cleanup journal and verified writes. It does not wait for a supplier poll, healthy telemetry or a periodic supervisor tick. New IOG charge starts are refused inside that margin, and authority is rechecked immediately before charge enable. Charging may finish slightly early; this is a deliberate cost-protection margin. Qualification and grace still cannot carry into the next half-hour. Venus retains its existing qualification and native expiry controls; Cheap Overnight retains its independent controls.

Timers are scoped to owner ID, acquisition attempt and deadline. Restart restores active or unfinished-cleanup timers; uncertain cleanup retries after one second. Retired owners, replacement actions and shutdown invalidate their old timers. No blind disable or speculative ownership restore has been introduced.

## Verification

Fourteen new deterministic timing regressions exercise the real platform and control lifecycle against simulated registers. They cover the observed stale-then-fresh load scenario, rejected supplier evidence, rejected load evidence, concurrent arrivals, exact deadline scheduling without new observations, half-second readback latency, retry, external settings changes, owner replacement, changed deadline, restart, unfinished cleanup, shutdown, Emergency Stop and fresh qualification of the next half-hour. Existing 44 IOG charging journeys remain in the suite, covering both Octopus device interfaces and both Venus transports.

Release validation includes the full Node 24 regression suite, Node 22 IOG/control compatibility tests, native HAP checks, packed-package verification and dependency audit. The publication workflow repeats source and packed checks, requires a matching runtime digest and pinned tarball digest, and publishes the immutable versioned artifact through GitHub trusted publishing.

No production devices, charger commands, Homebridge deployment or production configuration changes are involved in these tests. Timely physical stopping under an unresponsive inverter, blocked transport, process suspension or power failure cannot be guaranteed by software. The new margin addresses the observed supervisor/preflight delay; a live follow-up is still needed to verify physical timing. These control checks do not establish the supplier's billed rate or contractual eligibility.

Solar Local Learning remains a customer feature. Enhanced experimental Octopus diagnostics remain developer-only. The 4.2.4 release note is retained, updated to 4.2.5 with the three short timing improvements; its archived 4.2.4 copy remains unchanged.
