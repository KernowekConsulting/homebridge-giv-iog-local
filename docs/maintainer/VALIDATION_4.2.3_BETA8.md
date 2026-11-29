# GivHome 4.2.3-beta.8 validation

This beta routes the 30-, 60-, 90- and 120-minute Charge and Export tiles through the existing site coordinator on Marstek-enabled sites. Venus support during timed export is bounded by net household demand, export headroom and the configured device reserve. The existing percentage controls retain their combined SOC targets.

The release adds simulations covering the eight timed actions, preservation of percentage preferences, restart recovery, stale meter data, charge and export limits, and cancellation of a two-hour export acquired through the production HomeKit handler. The new behaviour has no live Pi validation or formal resource measurements.

The project owner authorised GitHub and npm beta publication on 29 November 2026. The tagged publication workflow runs the source suite, native HAP tests, dependency audit and packed checks, and verifies the tarball digest before npm publication.
