# GivHome 4.2.4-beta.5 validation

Built on the published beta.4 commit 0dd1424956a125e8955dd3170dfda0c3ade5d6bc, retaining its Battery Care, AIO and Venus fixes. The IOG schedule-only activation and withdrawal-inferred grace are replaced by opt-in measured EV evidence and half-hour qualification.

Owner requested beta.5 deployment on 7 December 2026, with stable promotion after checking the beta. No physical EV validation or confirmed supplier billing entitlement is claimed. The evidence MVP and both topology declarations default false, including upgrades. Cheap Overnight remains independent.

The earlier 4.2.3-based MVP passed 1,071 full-suite checks and 284 final focused checks. Those results do not substitute for beta.5 regression checks. The beta.5 source suite, packed checks and native HAP checks are recorded separately with the release artifact.

No test commands target a production inverter or charger. Flight Log messaging excludes API keys, bearer tokens, account/device IDs and raw supplier error text. Public release notes explain the normal-rate charging risk and required user action.

Beta.5: Node 24.23.0 full suite 1,100/1,100 passed; native HAP 19/19 passed; final evidence/configuration/Battery Care checks 54/54 passed; npm audit zero vulnerabilities. Runtime hash: 6843b00f9e590ebb3728e910c772683540f9235ef42cc8e8fcedae7d107f1d25.
