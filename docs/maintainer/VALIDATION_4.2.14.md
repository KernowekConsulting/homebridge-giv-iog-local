# GivHome 4.2.14 validation

Node 22.24.0 passed 1,437 tests. Node 24.24.0 passed the 1,391 packaged tests and 46 development tests using the packed runtime. Node 24.22.1 matched the Pi and passed all 1,437 tests with the packed runtime. No skipped tests. Package checks, release note checks and predicted solar harness passed.

Separate replay passed 225 tests, including 1,717 logged frames checked under eight conditions. The synthetic joined hour used 8-second intervals, 700–4,800 W house demand, simulated 6 kW when AIO enabled, modelled Venus power and a deliberately aged meter reading. AIO disable was asserted and the fixture explicitly stopped Venus. Both resumed on the first fresh cycle 8 seconds later. 439 samples had the AIO enabled and Venus charging at least 2.3 kW. Maximum modelled import 13.3 kW. Both stopped 24 seconds before the boundary. This tests control logic, not physical response times or measured charging rates.

The local installation returned to Eco with fresh Gateway readings and successful Octopus polls. No live Power Up delivery is claimed.
