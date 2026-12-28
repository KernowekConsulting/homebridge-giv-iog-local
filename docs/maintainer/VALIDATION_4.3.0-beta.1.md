# GivHome 4.3.0-beta.1 validation

Base v4.2.15-beta.4. Simulation and isolated Homebridge fixtures only. The everyday Optimiser defaults to Off. Holiday Mode remains separately opt-in. This beta targets one CH All-in-One. Hardware and resource qualification remain outstanding.

- Node 22.24.0 and 24.24.0 each passed the full regression and native HomeKit runs with 1,628 test executions, zero failures and zero skips.
- The packed regression selection passed 541 checks plus 19 native HomeKit checks on both versions. The publication workflow repeats source and packed validation and verifies the package digest.
- 1,164 direct Octopus comparisons matched 4.2.14, covering direct EV timing, startup, polling cadence and brief draws.
- The Optimiser suite includes 30,000 generated cases plus priority, fresh evidence, withdrawal, interrupted command recovery, user stops and mode changes. The replay compared 12 eligible evening histories with historical half-hour prices and used separate price and demand stress cases. Holiday dispatch matched beta.4 with the same settings across both away profiles.
- Financial gains depend on the home, import and export prices, weather, subsequent demand and whether a booked session delivers. An unexpected load can make an early sale worse than waiting. No earnings or physical behaviour are guaranteed.
- The release authority is limited to the npm beta channel. There is no live equipment deployment in these checks.
