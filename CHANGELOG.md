# Changelog

## 4.3.0-beta.1

Standard looks for better Agile Outgoing prices while keeping energy for your home. Aggressive can sell more when the extra income covers peak electricity later. Holiday plans around the dates you’re away. Your usual settings stay in place until you opt in.

## 4.2.15-beta.4

GivHome can confirm a Wallbox bonus charge sooner when readings arrive late. If Octopus controls your car directly, your usual checks stay the same.

Flight Logs now record Venus temperature alongside power when available, without extra battery checks.

## 4.2.15-beta.3

- Power Up now shows one charging option for your setup. Selecting it clears the conflicting choice that could prevent Holiday Mode planning ahead.
- GivHome finds your Octopus tariffs automatically. Holiday Mode accepts UK dates and times.
- Choose which Apple Home tiles to show for Holiday Mode, Free Electricity, Smart Charging and Profitable Export.

## 4.2.15-beta.2

- Holiday Mode can sell spare energy while you’re away. Includes optional Venus support, standalone Power Up charging, advance sales before joined sessions and priority for confirmed Axle events through a local schedule.

## 4.2.15-beta.1

- If you use Octopus Agile Outgoing, Evening Excess Export can now keep spare energy when selling it would cost more to replace overnight. Turn on Profit Guard in Evening Excess Export. Manual exports are unchanged.

## 4.2.14

- GivHome can recover more quickly after a brief interruption during Octopus Power Up. Joined back-to-back sessions can run together. The All in One gets first call on available power, with Venus using the remaining headroom.

## 4.2.13

- GivHome can once again check which Octopus Power Up sessions you’ve joined. Intelligent Octopus Go protection and Cheap Overnight are unchanged.

## 4.2.12

- GivHome now rechecks a pending Wallbox bonus charge as soon as a fresh Home/Load reading arrives. This helps avoid missed smart slots while keeping EV charging checks and Cheap Overnight unchanged.

## 4.2.11

- Connect myWallbox over a trusted home network before enabling optional Intelligent Octopus Go battery control. GivHome encrypts the sign-in details in the browser.

## 4.2.10

- Enforce the previous control deadline even if a timer fires early or runs late. Supersedes 4.2.9, which did not reach npm.

- Replace the Wallbox trial with optional IOG home battery control and clearer sign-in fields. Existing accounts must reconnect.
- Add independent charging for joined Power Up sessions with a site import budget and priority for Cheap Overnight.

## 4.2.8

- Add an optional seven-day Wallbox/BMW observation for Intelligent Octopus Go and model joined Power Up sessions in Flight Logs.
- Improve recovery after interrupted Octopus polls while retaining measured EV checks and Cheap Overnight priority.
- Balance Venus and AIO discharge using usable charge above reserve. Improve Eco recovery after export and add an optional Manual schedule fallback for prolonged Gateway outages.

## 4.2.7

- Keep authorised Venus charging through brief Gateway data gaps using fresh, verified meter readings and the configured import limit.

## 4.2.6

- Restore Venus control after a damaged diagnostic journal prevents it from starting. Preserve the journal and resume from fresh readings.
- Retry an unconfirmed Venus stop within a bounded window and verify that output has stopped before resuming Eco.

## 4.2.5

- Re-evaluate IOG promptly when a fresh Home/Load reading arrives, without waiting for another Octopus poll. Preserve the existing charging, cap and freshness checks.
- Begin owned IOG charge cleanup 30 seconds before qualification ends, allowing time for identity, ownership and readback checks. Prevent new IOG charge starts during this margin; retry uncertain cleanup and restore its timer after restart. Cheap Overnight retains its own control.

## 4.2.4

- **Action required:** additional IOG home-battery control is off by default. Review your IOG settings, Cheap Overnight hours and targets after updating.
- Require a smart dispatch, fresh Octopus EV power and smart-control status, supporting GivEnergy Home/Load, and fresh enabled Charge Cap evidence before new bonus battery control can activate.
- Read Charge Cap without changing EV settings. With the cap off or unavailable, withhold new bonus control because remaining cheap allowance cannot be verified. Cheap Overnight continues independently.
- Keep grace within an already-qualified half-hour; require fresh qualification in the next half-hour. Emergency Stop takes priority.
- Remove the dependency on fresh Venus telemetry for IOG qualification and retire the home-battery exclusion confirmation. Home/Load must include the EV charger.
- Preserve Solar Local Learning across upgrades, with bounded daily forecast comparisons and clearer handling of missing observations. No automatic forecast corrections are enabled.
- Improve Battery Care pacing, AIO charge-rate reconciliation, Venus recovery and coordinated battery control. Preserve saved Octopus polling intervals; the default remains 120 seconds.
- Promote the beta.9 control logic after Node 22/24, packed-package and 44 additional simulated charging journeys passed. Enhanced experimental Octopus diagnostics remain developer-only.

## 4.2.4-beta.9

- Read Octopus Charge Cap without changing the owner’s EV settings.
- Require fresh enabled-cap evidence alongside existing EV power, smart-dispatch and Home/Load checks for new bonus battery control.
- Withhold new bonus control when the cap is off or unavailable because remaining cheap allowance cannot be verified.
- Wait for a new EV power measurement after cap confirmation or recovery; preserve already-qualified half-hour grace and independent Cheap Overnight charging.
- Preserve Solar Local Learning and the absence of a Venus telemetry dependency.

## 4.2.4-beta.8

- Remove the dependency on fresh Venus readings for IOG qualification.
- Retain fresh Octopus EV power, smart-control status, dispatch and Home/Load corroboration checks.
- Preserve beta.7 Solar collector improvements and qualified-half-hour grace.

## 4.2.4-beta.7

- Preserve bounded daily solar forecast-versus-observed evidence across upgrades and prioritise forecast/half-hour retention over minute detail.
- Add build gates for Solar collector telemetry and forecast wiring; daily comparisons remain observational, with no automatic corrections.

- Subtract fresh, measured Venus AC charging power from Home/Load before checking EV load.
- Remove the manual home-battery exclusion confirmation; stale or unavailable Venus readings prevent new qualification.
- Log raw, subtracted and adjusted supporting-load evidence.

## 4.2.4-beta.6

- Clarify the IOG enable switch, GivEnergy Home/Load confirmations and optional Octopus device selection.
- Keep beta.5 charging logic and defaults unchanged.

## 4.2.4-beta.5

- Turn additional IOG control off by default to reduce the risk of home-battery charging at the normal rate.
- Add device-specific Octopus EV power checks and site-load corroboration.
- Limit grace to a half-hour already supported by charging evidence.
- Add redacted Kraken messaging and qualification evidence to the Flight Log.
- Retain beta.4 Battery Care, AIO and Venus fixes.


## 4.2.4-beta.4

- End IOG charging on the All-in-One and Venus when Octopus withdraws a slot outside the grace gates. Within the gates, keep the chosen behaviour until grace expires.
- Allow early-end grace from :03 to :26 and :33 to :56, within the configured limit. Keep normal slot ends exact and preserve Cheap Overnight ownership.

## 4.2.4-beta.3

- Pace overnight charging independently and catch up through the end of the window.
- Verify the All-in-One charge rate in watts and restore its previous AC limit after charging.

## 4.2.4-beta.2

- Let fresh, qualified Venus zero-power evidence clear an uncertain stop before Eco recovery.
- Reduce Venus output promptly when fresh Gateway readings show surplus in Eco.
- Use the configured grid export ceiling for observed AIO export assistance, retaining a household buffer.
- Record paired readings, proposals and command outcomes in the Flight Log.

## 4.2.4-beta.1

- Add bounded Marstek household support during observed high-power All-in-One export started outside GivHome.

## 4.2.3

- Fix optional timed and percentage controls failing to return when re-enabled.
- Improve Gateway connection handling and recovery for parallel AIO and Marstek installations.
- Coordinate timed charging and export across the AIO and Venus.
- Increase Venus household support when its battery percentage is higher.
- Improve percentage-control acknowledgement and keep accepted requests visibly On during recovery.
- Improve export recovery logging.

With thanks to [mimikm](https://github.com/mimikm/GivEnergy-Gateway-Modbus-Coms-) and [dewet22](https://github.com/dewet22/givenergy-modbus) for their open-source work.

## 4.2.3-beta.8

- Coordinate timed Charge and Export for 30, 60, 90 and 120 minutes on Marstek sites.
- Limit Venus support during timed export to net household demand and available export headroom.
- Release coordinated control at the deadline or when the tile is switched off.

## 4.2.3-beta.7

- Restore selected timed Charge and Export tiles with combined battery controls enabled.
- Re-register percentage tiles after disabling and re-enabling.
- Retain beta.6 Venus balancing, Gateway and export recovery improvements.

# 4.2.3-beta.1

- Steadier Gateway readings through connection reuse and heartbeat replies.
- Keeps existing AIO communication, battery controls and continuity fallbacks.
- Local testing only.

## 4.2.2

- Fix delayed Venus household-support recovery after Local API timeouts.
- Reconcile confirmed stops without repeatedly restarting cleanup.
- Show observation age, recovery decisions and requested versus measured power in logs.

## 4.2.1

- Keep the AIO charge slot armed at the Cheap Overnight target, including across a Homebridge child bridge restart.
- Hand over to IOG protection when Cheap Overnight ends during a smart slot or Grace Period.
- On the AIO, IOG’s **Pause Charge** mode now pauses discharge as well.

## 4.2.0

- Added optional Marstek Venus E 3.0 support for compatible GivEnergy All in One and Gateway installations.
- Added separate AIO and Venus charge levels alongside combined Battery SOC in Apple Home.
- Added **Charge To** and **Export To** percentage controls for homes with both batteries.
- Extended **Cheap Overnight**, **Night Target**, and **Intelligent Octopus Go** battery protection to coordinate both batteries.
- Added guided Venus setup and firmware rechecks in Homebridge settings.
- Improved charging controls, Intelligent Octopus Go pause protection and settings restoration on supported GivEnergy AC-coupled inverters.

## 4.2.0-beta.10

- Restore read-only Venus telemetry after a firmware identity change and require a fresh battery check before control resumes.
- Report the failed commissioning step, command acknowledgement, measured power and stop outcome.
- Record per-battery SOC, measured AC energy and site grid energy for Eco, charging and export, with sampling coverage and control transitions.
- Clear temporary Venus setup warnings after verified control recovery.
- Require a sustained SOC drop before topping up again after Cheap Overnight reaches its target.

## 4.2.0-beta.8

- Allow bounded Venus house support with a verified Gateway reporting zero online AIOs.
- Reuse the identity check within a queued manual pause command.

## 4.2.0-beta.7

Beta Marstek Addon. Not for public use
except IH

## 4.2.0-beta.6

Beta Marstek Addon. Not for public use

## 4.2.0-beta.5

Beta Marstek Addon. Not for public use

## 4.2.0-beta.4

Beta Marstek Addon. Not for public use

## 4.2.0-beta.3

Beta Marstek Addon. Not for public use

## 4.2.0-beta.2

Beta Marstek Addon. Not for public use

## 4.2.0-beta.1b

Beta Marstek Addon. Not for public use

## 4.2.0-beta.1

Beta Marstek Addon. Not for public use

## 4.1.3 — Restore AC-coupled charge commands (8 November 2026)

- Retired the obsolete CE/AC engineering flag, including false defaults saved by older settings pages, so selected charge and IOG protection features can run after fresh inverter validation.
- Preserved the main control switch, feature choices, action ownership, readback checks and restoration safeguards.
- Clarified that response bytes, verified register settings and observed battery power are separate evidence. Charge 30m remains available; Charge Target remains a preference.
- Upgrades can resume already-enabled features previously blocked by the retired flag. Use the main control or individual feature switches to keep them disabled.

## 4.1.2 — 4 November 2026

Simplified confirmations for supported single-phase AC-coupled inverters. Model, firmware and control checks replace the separate engineering confirmation; charging and pause choices remain independent. Existing explicit control opt-outs are respected.

## 4.1.1 — Clearer release history (22 October 2026)

- Simplified the main changelog to show stable releases, with the beta-cycle improvements consolidated under their final releases.
- Retained beta history in GitHub prereleases and tags.
- Updated the changelog included with the installed plugin. Battery controls and behaviour are unchanged from 4.1.0.

## 4.1.0 — Emergency Stop and Solar-Aware Cheap Overnight (21 October 2026)

### Emergency Stop

- Added Emergency Stop in Apple Home, available by default on supported systems with battery control enabled, with an option to hide it in Plugin Config.
- Added verified cancellation of an unwanted forced battery charge or export and restoration of normal Eco operation.
- Preserved eligible future schedules while cancelling the current occurrence. New actions can start once the stop is verified, without waiting for the old finishing time.
- Retained unfinished recovery across restart, with a visible fault when the result cannot be verified.

### Solar-Aware Cheap Overnight

- Added forecast-based selection between three overnight battery levels, with editable forecast boundaries and targets.
- Added an Apple Home switch to choose forecast-based charging or the normal Night Target.
- Kept the normal Night Target as the ceiling and fallback; retained IOG protection’s independent target.
- Calculated the Solar 2mrw tile scale from the combined capacity of every configured array while retaining each array’s direction, tilt and shading in its forecast.
- Set tomorrow’s forecast to refresh every 90 minutes and removed the manual scale and refresh settings.

### Local Learning

- Enabled Local Learning by default, observing energy use, solar generation, forecasts and charging response from existing readings, with an option to disable it in Plugin Config.
- Kept learning on the Homebridge device, with bounded storage. This foundation does not calculate or change charging targets.

### Clearer controls

- Renamed the Cheap Overnight percentage slider to Night Target, preserving its saved value and accessory identity.
- Separated enabling Octopus Flux Export from showing its optional Flux Out tile in Apple Home. Retained configured export rules and startup behaviour.
- Reorganised Plugin Config and rewrote its guidance in GivHome’s voice, keeping related choices together and simplifying the setup journey.
- Removed the inaccessible export-meter comparison while retaining Agile Export planning, Apple Home control and local export measurement.
- Updated the GivHome plugin logo.

### Control continuity

- Improved action ownership and interrupted cleanup so borrowed settings are restored without overwriting later changes made elsewhere.
- Preserved Cheap Overnight priority and the handover to enabled IOG protection afterwards.
- Preserved existing configuration, Apple Home accessory identities, Eve history, Local Learning data and saved control state through the revised Config UI and restart readback.

## 4.0.2 - 2026-10-14

Corrected the unintended sharing of Cheap Overnight's saved Charge Target with IOG. IOG now uses independent `iogChargeTargetSoc` (default 100%) for command resolution and decision logging. Slider reconciliation requires an active Cheap Overnight owner and rechecks ownership on the transport queue. Timed Charge uses configured `targetSoc`; engineering Manual Charge and export remain unchanged.

Retained Cheap Overnight window priority, verified cleanup before IOG handover, original snapshots and model-aware HR20/HR116 readback. HR242 stays diagnostic-only. Added regressions for slider45/SOC46/IOG100, slider edits during IOG, queued handover, distinct targets at the overnight boundary, configuration/reload isolation, timed Charge and failed IOG readback. No live Pi deployment or inverter changes are authorised by this release task. Existing restart-restoration and live-boundary limitations remain.

## 4.0.1 - 2026-10-10

4.0.1 starts with an everyday expectation: when you choose an overnight charging period and a Battery Level, GivHome should work towards that plan and take care of the settings it borrows.

Two problems brought us here. The general AC charge target and the limit for an individual charging slot can disagree. Intelligent Octopus Go can also need to protect the battery while Cheap Overnight is using the same overnight period.

This release promotes the privately tested Charge Target update, based on the exact published `homebridge-giv-iog-local@4.0.0` package. The separate HR242 ceiling is diagnosed but remains unchanged by GivHome.

Charge Target no longer appears Off after routine telemetry updates or a stale connection. A native HomeKit regression test covers both paths and confirms the selected percentage is retained. Its lit state represents a saved setting, not charging activity.

The owner's CH trial confirmed active target readback and IOG command resumption after two live-session restarts. The 15:30 session subsequently left HR96 disabled. Raising HR242 from 80% to 100% in the official app restored approximately 5.7 kW charging with the schedule unchanged. GivHome does not write or restore HR242. Original pre-session restoration across restart, a complete live overnight boundary and a full recording replay remain unproved. Cleanup keeps HR96 disabled even if a captured schedule was enabled.

### Choosing a charging target in Home

Charge Target adds a percentage slider alongside the existing Home tiles. You can look at Solar 2mrw and choose how much room to leave in the battery without opening Homebridge settings.

The saved target is shared by Cheap Overnight, IOG charge-mode protection and timed Charge tiles. It does not enable charging, alter a charging period, change an export reserve or constrain solar charging. Its 4-100% range follows the validated general AC-charge control. Configuration now uses that same minimum.

The preference is saved atomically in a per-inverter local file, with restricted permissions. It survives restart; a changed configured target takes precedence. Hiding the tile returns to the configured target after restart. The file is separate from Homebridge's configuration, which is left untouched.

During a charge owned by this running instance, target changes use the shared command queue, fresh ownership checks, read-compare-correct-verify and only HR20/HR116 writes. Times, power, charge enable and the original cleanup snapshot remain unchanged. Rapid slider movements are combined, failed verification retains the requested target for retry, and a communication fault is published instead of claiming verified success. The percentage represents the requested target; HR242 remains diagnostic-only.

The tile has a new stable identity. Its exposure requires the existing control gates, a supported target profile and a charging feature; CE/AC also requires its explicit live-write gate. Invalid slider values and on/off attempts are refused without inverter writes. Existing accessories are not recreated.

### Giving Cheap Overnight its own time

This build gives enabled Cheap Overnight priority during the configured overnight period. Intelligent Octopus Go continues to follow its charging information, while holding back new battery-protection commands during that time.

The Cheap Overnight command uses the end of the overnight period you chose. When that period ends, the aim is to finish the command, put the borrowed settings back and hand over to IOG if a suitable Smart Window remains active. Otherwise, GivHome should return to Eco.

Offline tests cover that complete handover, including an IOG period continuing beyond the overnight end. Cheap Overnight uses its own configured end time rather than the combined cheap-period end. A full overnight boundary still needs live validation.

### Looking at the charging limits together

Before temporary charging, the build reads the existing AC charging settings and compares the general controls with the requested Battery Level. It changes differing values and checks them before enabling charging.

The saved settings now include the AC charge limit's enable setting, as well as the existing times, charge enable, power and general target. The build writes the saved general limits, times and power back when the temporary command ends and checks the complete restored set. As in 4.0.0, cleanup leaves charging disabled; it does not re-enable a previously enabled customer schedule.

Extending the same IOG command keeps the original snapshot. A new owner must finish the old command's cleanup before taking over. Unsupported target profiles and incomplete or invalid fresh settings are refused before charge writes. Requested general targets below 4% are refused, matching the compared command definitions.

On CH/All-in-One systems, it also reads the separate AC Charge 1 upper limit and reports a disagreement with the requested target. That limit is left unchanged until we establish a safe model-specific way to write it.

**The reported charging stop at 80% has not yet been proved fixed.** The separate limit may still affect AC charging. Reading back the requested general target is not proof that the battery will reach it.

For readers following the register investigation:

| Control | What this build does |
| --- | --- |
| `HR20` - AC charge upper-limit enable | Saves the existing value, compares it with the requested target setting and writes it back during restoration. |
| `HR116` - General AC charge upper SOC limit | Compares and checks the requested target before enabling charging; writes back the saved value afterwards. |
| General target settings | Requests `HR20=0`, `HR116=100` for 100%; requests `HR20=1`, `HR116=<target>` for a lower target. |
| `HR242` - CH/AIO AC Charge 1 upper SOC limit | Reads and reports a mismatch. This build does not automatically write it. |

### What we have checked, and what remains

The existing software checks, Predicted Solar tests and package checks pass. Twelve new offline tests exercise the charge and automation methods with a simulated inverter. They cover unsupported and invalid starts, general-limit restoration for CH2344G083, CE2225G298 and ED2151G182, restoration failure, command extensions, different owners, the overnight end, and handovers to or from IOG charge and pause protection.

Charge Target adds 20 setting and runtime tests, plus four tests using real Homebridge 2.4.0/HAP services and platform construction. These cover persistence, configuration precedence, native percentage handlers, control gates, burst updates, active changes across CH/CE/ED, failed verification, ownership, window boundaries and telemetry/stale-connection publication. All 36 runtime/native tests passed on the Pi's Node 24.21.0. The owner also exercised the Apple Home slider and observed active general-limit readback and the corrected tile presentation.

Before the first trial, the installed Pi source matched all 42 files in the published 4.0.0 package. Recorder evidence confirms IOG command resumption after restart, but not original pre-session snapshot restoration across restart. A complete recording replay, broader model validation and live overnight results remain outstanding. The [release record](docs/maintainer/RELEASING.md) describes the verified scope and limitations.

### Keeping the history available

Release notes and the full changelog are linked from the README and included in the npm package. A matching GitHub release body is prepared, and the published 4.0.0 history below is preserved.

Full Changelog comparison: [v4.0.0...v4.0.1](https://github.com/KernowekConsulting/homebridge-giv-iog-local/compare/v4.0.0...v4.0.1).

## 4.0.0 — Direct-local GivHome

4.0.0 promotes the validated 4.0.0-beta.3 direct-local implementation to the first stable v4 release. It retains the mature direct local GivEnergy telemetry and guarded control baseline, Intelligent Octopus Go / Smart Window behaviour, Cheap Overnight, Evening Excess Export, Flux and Agile export intelligence, Eve Energy history, Predicted Solar, fast cached Apple Home command state and background authoritative inverter reconciliation.

The public product remains `homebridge-giv-iog-local` / GivHome. The compatibility platform alias `GivHomeModbus` and established accessory identity recipes are deliberately retained to protect Homebridge/HomeKit continuity. Core local telemetry and control do not require GivTCP, MQTT or GivEnergy Cloud.

Release validation covers source/build integrity, Config UI parity against the mature 1.3.1 functional baseline, JavaScript syntax, release verification, Predicted Solar harness and npm publication contents. A production switchover from the live 1.3.1 controller was deliberately not performed as part of release preparation, to avoid placing two controllers in contention for the same inverter and HomeKit surfaces.
