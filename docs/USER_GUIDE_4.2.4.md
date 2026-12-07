# GivHome 4.2.4 — Intelligent Octopus Go user guide

## Action required after updating

IOG battery control outside Cheap Overnight is off by default in this update, including for existing users. Your configured Cheap Overnight charging continues independently.

A scheduled Octopus slot alone does not establish cheap household electricity. Our billing investigation found several issued daytime slots billed at the full rate when the EV was not charging. Previous versions could charge home batteries during those slots. Version 4.2.4 requires evidence of actual EV charging before activating additional IOG battery control.

## Set up Intelligent Octopus Go

Open Homebridge → Plugins → GivHome → Plugin Config → Intelligent Octopus Go.

1. Enable **Read Intelligent Octopus Go smart slots** and enter your Octopus API key and account number.
2. Enable **Protect the home battery during smart slots**.
3. Choose **Home-battery behaviour**. **Charge towards the IOG target** charges the home battery towards your selected IOG target once the charging checks qualify. Other supported protection modes control discharge without selecting a battery top-up.
4. Set your **IOG battery charge target**. This is separate from the Cheap Overnight target.
5. Set **Extra protection after EV charging stops (minutes)**. This is a maximum grace period, not an extension into another billing half-hour.
6. Read the power-reading requirements below before enabling **Enable IOG control outside Cheap Overnight** and confirming the two Home/Load settings.
7. Save your settings.

Enabling the original protection switch alone is not enough. The additional IOG enable switch and both measurement confirmations must also be enabled for the new checks to activate battery control. Do not tick a measurement confirmation simply to make the feature run.

## Understand the two Home/Load confirmations

These refer to the GivEnergy Home/Load reading used by GivHome, not grid import. No terminal access or Pi display is needed to configure them, but you do need to know what your electrical measurement includes.

**GivEnergy Home/Load includes the EV charger** means the EV charger’s consumption is included in that reading. If the charger is outside the measurement, leave this off.

**GivEnergy Home/Load excludes charging all home batteries** means charging the home batteries does not appear as household consumption in that same reading. An AC-connected battery, such as a Marstek Venus, may appear as household consumption while charging. If it does, the current checks cannot safely use that reading to corroborate EV charging.

If either statement is uncertain, leave its confirmation off and seek help establishing the measurement arrangement. GivHome cannot establish the wiring arrangement from a checkbox. A rise in grid import alone does not establish EV charging.

## What happens when you plug in

Plugging in, receiving a scheduled slot and physically charging are separate events.

- **Before EV charging is established:** GivHome leaves battery behaviour unchanged. It does not pause discharge just because a slot is scheduled. The home battery may briefly supply the EV while detection catches up.
- **When charging qualifies:** GivHome activates your selected IOG battery behaviour, subject to the existing control gates and supported battery controls.
- **When charging stops or fresh evidence becomes unavailable:** an already qualified half-hour may retain its selected behaviour under your grace setting.
- **At the half-hour boundary:** qualification cannot carry into the next half-hour. That half-hour needs its own charging evidence.

A planned slot alone, smart-control status alone or a household power surge alone cannot start the additional battery control. GivHome requires the relevant smart dispatch, Octopus smart control in progress, a fresh positive EV power reading and a corresponding fresh Home/Load reading.

If the EV is already at its charge limit and does not charge, the scheduled slot alone will not activate home-battery charging. Missing EV telemetry is treated as unavailable evidence; it is not proof of zero EV consumption.

## Detection time

The default Octopus polling interval is 120 seconds; an existing saved interval is preserved. Detection depends on both the next GivHome poll and when Octopus supplies a fresh measurement. It is not guaranteed to complete within 120 seconds.

The current checks require Octopus EV power of at least 0.5 kW, measured within the current half-hour and no more than 150 seconds old. Home/Load must be no more than 15 seconds old and sufficiently large to support the reported EV load, allowing a 500 W tolerance. These checks reduce risk; they do not determine the billed rate.

## How grace works

For example, if EV charging qualifies the 14:00–14:30 half-hour and stops at 14:12, a 30-minute grace setting can retain the selected behaviour only until 14:30. It cannot extend it to 14:42.

A shorter grace setting may end the behaviour earlier. Set grace to zero to remove the additional grace after charging evidence ends. Detection and control are still subject to polling and measurement delays.

Emergency Stop takes priority over grace. Manual overrides and other control gates can also prevent automatic action.

## Cheap Overnight

Check your Cheap Overnight start time, end time and target against your tariff. These are user-configured hours; a planned daytime IOG slot does not change them.

Cheap Overnight operates under its own settings and takes priority when it overlaps IOG control. Changing its target does not change the separate IOG charge target.

## Check your first charging session

During a real daytime smart charge, compare the EV’s charging indication with GivHome’s Flight Log. Look for **GivHome IOG qualification evidence** and the following reasons:

| Reason | Meaning |
|---|---|
| `charging-observed` | The charging and supporting measurement checks passed. |
| `qualified-half-hour-grace` | A previously qualified half-hour is being retained under grace. |
| `disabled` | The required IOG enable settings are not all enabled. |
| `no-smart-dispatch-at-measurement` | No qualifying smart dispatch covers the EV measurement time. |
| `ev-power-missing-stale-or-outside-half-hour` | The EV power evidence does not meet the requirements. |
| `ct-unavailable-or-contradictory` | The measurement confirmations or supporting Home/Load evidence do not meet the requirements. |
| `stop-or-fault` | A stop, hold or control gate prevents activation. |
| `qualification-storage-failed` | GivHome could not save the qualification safely; activation is refused. |

An enabled switch does not prove that a charging session has qualified. Confirm activation in the log and check the actual battery behaviour.

The Flight Log also records **GivHome Kraken message evidence**, including available fields, measurement times and request outcomes. It excludes API keys, tokens and account identifiers. Do not publish credentials or an unreviewed configuration when requesting help.

If charging is unexpected, use Emergency Stop. Do not enable extra settings or repeatedly change battery modes to force qualification. Keep the relevant timestamped Flight Log records for investigation.

## Octopus EV or charger ID

Usually leave this blank. GivHome selects automatically when Octopus reports one eligible EV or charger. If several are reported and selection is ambiguous, the advanced field allows the correct Octopus API device identifier to be specified. It is not your account number or the charger’s serial number. Obtain the correct identifier with support rather than guessing.

GivHome does not require a Wallbox integration or take over EV charging through OCPP.

## Billing and scope

These checks reduce the risk of unwanted normal-rate home-battery charging. They cannot guarantee how Octopus will bill a particular half-hour. We are awaiting written clarification from Octopus.

This is a best-efforts build, based on the evidence currently available. Use it at your own discretion. To the extent permitted by law, we accept no liability for costs or losses arising from its use.
