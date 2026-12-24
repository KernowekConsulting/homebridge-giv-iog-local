# 4.2.10 validation scope

Simulated single CH AIO, Gateway and Local API Venus with mocked charger, meter and supplier events. See tools/bonus-control.test.js for charge ownership, cancellation, tariff overlap, timing and meter loss. Test both source and packed package before distribution. No physical control or billing validation is claimed. The site budget is a software guard and cannot bound unmanaged transients.

The continuity suite simulates an early timer and delayed callback. Both require the old authority to stop before a new plan.
