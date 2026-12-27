# Holiday Mode beta validation

27 December 2026. Beta channel only. All optional controls default off. The qualification record covers the recursive runtime digest, including the configuration schema and plugin UI.

- Node 22 and Node 24 each passed 1,549 source tests and 1,503 packed tests, including native HAP, safety, ownership, network isolation, Power Up, IOG and overnight handover.
- The Pi loaded the candidate with unchanged settings. Its local schedule adapter returned a fresh, connected response with no upcoming event. Live Eco and both battery readings resumed after restarting the plugin child. Holiday Mode and Axle overrides remained off.
- Simulations cover conflicting solar readings, booking changes, lost meter data, failed refills, overlapping commitments and recovery. The install does not establish physical validation of holiday sales, an active Axle dispatch, or long-duration resource budgets.
