# GivHome 4.2.4-beta.7 validation

Owner authorised build, tests and GitHub-to-npm beta publication on 8 December 2026.

Supporting Home/Load now excludes measured AC input of all enabled configured Venus batteries. Local API polarity uses its decoded AC convention and bound device identity. Modbus requires an explicitly qualified configured AC direction. Samples must be within six seconds of now and of the AIO sample; stale, missing, malformed or unverified readings refuse new qualification. The obsolete manual battery-exclusion confirmation is removed. EV inclusion remains an installation declaration. Unmonitored AC batteries are not normalized.

Octopus positive power, status, dispatch, freshness, half-hour grace, Emergency Stop and default-off safeguards are unchanged. No live physical qualification or supplier billing entitlement is claimed.

Focused source tests passed 38 checks before release preparation. Publication requires the complete source suite, native HAP, audit and packed validation in GitHub Actions.

Owner also requested Solar collector improvements across v4.2.4 builds. Daily solar evidence (64 dates) is saved in the existing observer checkpoint outside the package; genuine pre-day forecasts are compared only with days having 99% observed coverage. MAE and bias remain unqualified observations because clipping/curtailment is unknown. Existing context fingerprints separate changed solar configurations. Raw retention prioritises forecasts and half-hours over minute detail, within unchanged disk/file limits. Every release verifier checks the collector startup, telemetry, forecast and module wiring. No legacy learner restoration, automatic corrections or reminder changes.
