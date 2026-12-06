# GivHome 4.2.4-beta.4 validation scope

- Replay Octopus withdrawal at the opening and closing grace gates and within the eligible interval.
- Verify the AIO charge-enable register is cleared after an ineligible withdrawal, eligible grace keeps the chosen charge behaviour for a bounded duration, and normal control resumes at expiry.
- Verify Venus charge continues within eligible grace and stops at expiry on both simulated transports, including with the Gateway unavailable.
- Verify Cheap Overnight retains charge ownership through an overlapping IOG withdrawal and that the Battery Care regression suite passes.
- Run source, package, and HomeKit validation before publishing the beta. Physical validation for this beta remains pending.
