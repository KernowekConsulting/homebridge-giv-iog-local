# GivHome 4.2.4 stable release validation

Owner approved stable promotion on 9 December 2026 after reviewing beta.9 and the additional Go simulations. Production control logic is unchanged from tag v4.2.4-beta.9. Changes are release identity, publication gates, documentation, Changelog and regression evidence.

Beta.9 passed its full source, native HAP, packed artifact and dependency audit checks. GitHub publisher run 48274346387 succeeded, and corrected candidate run 48274654569 passed on Node 22 and 24. NPM package integrity was verified after registry processing.

The additional 44 simulated journeys passed on Node 22, Node 24 and the packed beta.9 release. They connect real API decoding, cap evidence, qualification, AIO automation and ownership, Marstek context, planner and proposal guard to simulated Modbus and timed Local API command adapters. Both SmartFlexChargePoint and SmartFlexVehicle interfaces are exercised. The journey regression is retained as tools/iog-release-journey.test.js and runs in the release suite.

Coverage includes no/missing EV power, positive charging, cap off/unsupported/missing, cap re-enable warm-up, withdrawal and short grace, stale evidence, missing Venus telemetry, BOOST/TEST exclusion, Emergency Stop, Cheap Overnight ownership and 05:30 exit, exact half-hour expiry and reloaded qualification proof. The saved-proof check is not a complete Homebridge crash/restart test.

The Go decision authorises guarded software release. It does not claim physical BMW/Mini reporting availability, physical bonus-slot actuation validation, confirmed supplier billing eligibility, formal paired Pi resource budgets or contractual certainty. Without the required evidence, additional IOG control remains inactive, so EV battery-drain protection can be unavailable. Between-poll changes and supplier measurement delay remain limitations.

Solar Local Learning remains a customer feature. Enhanced experimental Octopus diagnostics remain developer-only and are excluded from the published runtime. No production device commands or configuration changes were used in these simulations.

Stable publication requires the matching version-scoped runtime digest, owner-approved stable record, full GitHub release suite, native HAP, zero-vulnerability audit and an exact packed-artifact hash. It publishes v4.2.4 to the NPM latest channel; beta.9 remains an immutable prerelease.
