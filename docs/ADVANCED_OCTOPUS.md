# Advanced Octopus features

These features are optional. Basic local monitoring works without Octopus.

## Intelligent Octopus Go

GivHome can protect the home battery during smart charging windows. It watches Octopus dispatch windows and applies local battery protection when configured.

## Octopus Flux Export

Flux Export uses the eligible peak window and your battery reserve settings to plan short export runs.

For CH/AIO systems, v4 uses observed/effective discharge power for energy budgeting. This is because the inverter may not obey the requested HR112 ratio during scheduled export, even when the register write succeeds.

## Agile Export

Agile Export can run as a planner/observer. In planner-only/dry-run mode it does not write to the inverter.

Live Agile export should only be enabled deliberately, with the acknowledgement setting, after planner evidence looks sensible.

## Agile Outgoing Profit Guard

If Octopus pays you a different export rate every half-hour on Agile Outgoing, you can ask Evening Excess Export to keep spare energy whenever selling it would cost you money.

1. In Evening Excess Export, turn on **Agile Outgoing Profit Guard**. Leave it off for fixed export tariffs.
2. Enter the full Agile Outgoing and electricity import tariff codes from your Octopus account. Both must end in the same region letter. Update them when your agreement changes. The public price feed cannot check your personal agreement.
3. Check the Cheap Overnight times against your tariff. Set your GivEnergy round-trip efficiency if you know it. The starting estimate is 86%.
4. Leave the extra return at zero to sell above break-even. Increase it if you want an allowance for wear or uncertainty. Arm Evening Excess Export as usual.

For example, at 7.9p/kWh overnight and 86% efficiency, the export price must beat 9.186p/kWh. GivHome uses the highest published import price across the coming overnight window. It keeps your reserve and allows for better prices later in the evening.

If prices are missing, stale or ambiguous, automatic evening sales wait. A two-minute buffer before a price change allows for the inverter clock. Check the Evening Excess Export decisions in the Flight Log for prices and reasons.

Manual exports remain available. The guard applies only to Evening Excess Export. You can leave the separate Agile Export planner switched off.
