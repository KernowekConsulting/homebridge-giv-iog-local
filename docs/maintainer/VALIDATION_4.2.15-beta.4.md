# Intelligent Octopus Go and Venus evidence beta

28 December 2026. Beta only. The source and packaged plugin were tested with Node 22 and 24, including native HomeKit tests and local UDP simulators. No live battery or vehicle commands were issued.

The standard Octopus setup matched 4.2.14 across 432 control scenarios, 12 migration and startup scenarios, and 720 timing simulations. In the three-minute test with a 30-second network interruption at the boundary, a direct vehicle again qualified after 60 seconds when the previous good poll was one minute before the slot and power readings were 45 seconds old. The extra polling schedule requires Wallbox control, its monitor and a charge point identified by Octopus.

For Wallbox, a simulated fresh supplier reading allowed a bonus start in a replay. Stale data, zero power, suspension, withdrawal and stalled progress did not. Separate tests covered the timed discharge pause, emergency stop and the handover to Cheap Overnight. The temperature test used existing simulated battery responses and checked the request count.

The results describe simulations. Physical slot performance, hardware qualification and resource budgets remain unverified.
