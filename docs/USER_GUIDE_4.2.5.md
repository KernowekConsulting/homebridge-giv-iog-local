# GivHome 4.2.5 — Intelligent Octopus Go user guide

## Action required after updating

IOG battery control outside Cheap Overnight is off by default in this update, including for existing users. Your configured Cheap Overnight charging continues independently.

A scheduled Octopus slot alone does not establish cheap household electricity. Our billing investigation found several issued daytime slots billed at the full rate when the EV was not charging. Previous versions could charge home batteries during those slots. Version 4.2.5 requires evidence of actual EV charging before activating additional IOG battery control.

## Set up Intelligent Octopus Go

Open Homebridge → Plugins → GivHome → Plugin Config → Intelligent Octopus Go.

1. Enable **Read Intelligent Octopus Go smart slots** and enter your Octopus API key and account number.
2. Enable **Protect the home battery during smart slots**.
3. Choose **Home-battery behaviour**. **Charge towards the IOG target** charges the home battery towards your selected IOG target once the charging checks qualify. Other supported protection modes control discharge without selecting a battery top-up.
4. Set your **IOG battery charge target**. This is separate from the Cheap Overnight target.
5. Set **Extra protection after EV charging stops (minutes)**. This is a maximum grace period, not an extension into another billing half-hour.
6. Read the power-reading requirements below before enabling **Enable IOG control outside Cheap Overnight** and confirming the Home/Load setting.
7. Save your settings.

Enabling the original protection switch alone is not enough. The additional IOG enable switch and the EV measurement confirmation must also be enabled for the new checks to activate battery control. Do not tick a measurement confirmation simply to make the feature run.

## Understand the Home/Load confirmation

This refers to the GivEnergy Home/Load reading used by GivHome, not grid import. No terminal access or Pi display is needed to configure them, but you do need to know what your electrical measurement includes.

**GivEnergy Home/Load includes the EV charger** means the EV charger’s consumption is included in that reading. If the charger is outside the measurement, leave this off.

Home/Load is supporting evidence for Octopus’s reported EV power. It may include other household consumption and home-battery charging; it is not an independent EV meter. IOG qualification does not depend on fresh Venus readings and does not require a battery-exclusion confirmation.

Outside Cheap Overnight, GivHome requires charging qualification before it starts IOG-controlled home-battery charging. A native battery schedule, manual action or another controller can charge independently of GivHome; their consumption is not proof of EV charging. The Octopus checks remain mandatory.

If you are unsure whether Home/Load includes your EV charger, leave that confirmation off and seek help establishing the measurement arrangement.

## Octopus Charge Cap

Charge Cap is your setting in the Octopus app. GivHome reads it and never changes it or prevents your EV from charging.

Outside Cheap Overnight, new IOG battery control requires a fresh reading confirming Charge Cap is enabled, alongside the charging and Home/Load checks. If you disable the cap for a longer journey, GivHome withholds new bonus battery control. Disabling the cap does not immediately make all charging expensive: cheap allowance may remain, but Kraken does not provide a reliable live balance for GivHome to verify.

After startup, re-enabling the cap or recovering from unavailable cap evidence, GivHome waits for an EV power measurement taken after cap confirmation. This can add detection time. A cap setting alone cannot qualify a half-hour.

If a half-hour has already qualified, changing the cap or losing its reading does not extend qualification. The existing grace setting can retain battery behaviour only within that half-hour. The next half-hour must qualify separately. Cheap Overnight continues independently.

## What happens when you plug in

Plugging in, receiving a scheduled slot and physically charging are separate events.

- **Before EV charging is established:** GivHome leaves battery behaviour unchanged. It does not pause discharge just because a slot is scheduled. The home battery may briefly supply the EV while detection catches up.
- **When charging qualifies:** GivHome activates your selected IOG battery behaviour, subject to the existing control gates and supported battery controls.
- **When charging stops or fresh evidence becomes unavailable:** an already qualified half-hour may retain its selected behaviour under your grace setting.
- **At the half-hour boundary:** qualification cannot carry into the next half-hour. That half-hour needs its own charging evidence.

A planned slot alone, smart-control status alone or a household power surge alone cannot start the additional battery control. GivHome requires the relevant smart dispatch, Octopus smart control in progress, a fresh positive EV power reading, a corresponding fresh Home/Load reading, and fresh enabled-cap evidence.

If the EV is already at its charge limit and does not charge, the scheduled slot alone will not activate home-battery charging. Missing EV telemetry is treated as unavailable evidence; it is not proof of zero EV consumption.

## Detection time

The default Octopus polling interval is 120 seconds; an existing saved interval is preserved. Detection depends on both the next GivHome poll and when Octopus supplies a fresh measurement. It is not guaranteed to complete within 120 seconds.

The current checks require Octopus EV power of at least 0.5 kW, measured within the current half-hour and no more than 150 seconds old. Home/Load must be no more than 15 seconds old and sufficiently large to support the reported EV load, allowing a 500 W tolerance. These checks reduce risk; they do not determine the billed rate.

Fresh supporting Home/Load readings trigger a new IOG decision immediately; the original measurement timestamps and freshness limits still apply.

## How grace works

For example, if EV charging qualifies the 14:00–14:30 half-hour and stops at 14:12, a 30-minute grace setting can retain the selected behaviour only until 14:30. It cannot extend it to 14:42.

A shorter grace setting may end the behaviour earlier. Set grace to zero to remove the additional grace after charging evidence ends. Detection and control are still subject to polling and measurement delays.

For **Charge towards the IOG target**, GivHome begins AIO cleanup 30 seconds before the qualified end to allow for identity, ownership and readback checks. It refuses new IOG charge starts during that margin. Charging may finish slightly early; an unresponsive inverter can still delay stopping. The timer is restored after restart, and uncertain cleanup is retried. Cheap Overnight keeps its own controls.

Emergency Stop takes priority over grace. Manual overrides and other control gates can also prevent automatic action.

## Cheap Overnight

Check your Cheap Overnight start time, end time and target against your tariff. These are user-configured hours; a planned daytime IOG slot does not change them.

Cheap Overnight operates under its own settings and takes priority when it overlaps IOG control. Changing its target does not change the separate IOG charge target.

## Octopus EV or charger ID

Usually leave this blank. GivHome selects automatically when Octopus reports one eligible EV or charger. If several are reported and selection is ambiguous, the advanced field allows the correct Octopus API device identifier to be specified. It is not your account number or the charger’s serial number. Obtain the correct identifier with support rather than guessing.

GivHome does not require a Wallbox integration or take over EV charging through OCPP.

## Local Learning and Solar collection

Local Learning records household and solar observations on your Homebridge device. Its saved data sits outside the installed plugin, so ordinary updates do not reset it. Your existing opt-out setting is respected.

The collector keeps a bounded daily comparison of forecasts received before each target day against observed solar production. Days with insufficient observation coverage are excluded. Missing data is not counted as zero production. These comparisons do not establish whether panels were clipped or curtailed, and they do not enable learned corrections or automatic charging decisions.

This collector is separate from the older experimental Solar learner. Updating does not restore missing historical observations or silently reactivate that older experiment.

## Billing and scope

These checks reduce the risk of unwanted normal-rate home-battery charging. They cannot guarantee how Octopus will bill a particular half-hour. We are awaiting written clarification from Octopus.

This is a best-efforts build, based on the evidence currently available. Use it at your own discretion. To the extent permitted by law, we accept no liability for costs or losses arising from its use.
