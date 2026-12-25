# Charge both home batteries during Octopus Power Up

**Join the session with Octopus first.** GivHome checks which sessions you’ve joined. It can’t join one for you. Once you’ve set up Power Up charging, you don’t need to create a separate charge schedule for each session.

**Update to 4.2.14 or later.** Version 4.2.13 fixed the session check. It failed in 4.2.8 (monitoring only), 4.2.10, 4.2.11 and 4.2.12. All four are deprecated on npm.

## Before you switch it on

You’ll need a single 6 kW GivEnergy All in One with a CH serial number, a GivEnergy Gateway and a [Marstek Venus E 3.0](MARSTEK_SETUP.md) using the Local API. Check that Venus battery control is enabled and the battery check shows **Ready**. This setup assumes one eligible meter on your Octopus account and one EV charger rated up to 7.4 kW.

## Set it up once

1. Follow [Set up smart slots](IOG.md#set-up-smart-slots). Choose **Charge towards the IOG target**. Only confirm that Home/Load includes the EV charger if you know it does. A Wallbox sign-in is optional.
2. Under **GivHome → Intelligent Octopus Go**, select **Charge both batteries during joined Power Up sessions**. Save and follow any restart prompt.
3. Check the session time in Octopus. When it starts, look at the power going into each battery. A combined percentage alone won’t tell you whether both are charging.

## What if the car is full?

Suppose you’ve joined a Power Up session from 10:00 to 11:00. Octopus also schedules your car for 10:00, but it’s already full. The car’s slot alone won’t start an IOG top-up. If GivHome verifies the Power Up session and the site checks pass, it can charge both home batteries towards **100%** while the car stays idle.

[Cheap Overnight](OVERNIGHT.md) takes priority during your configured overnight window when enabled.

## What if you’ve joined two sessions in a row?

Join both in Octopus. If the first ends at 15:00 and the second starts at 15:00, GivHome can keep charging across the hour. If there’s a gap, or it can’t confirm you’ve joined the second session, it won’t extend the first.

If a reading goes stale, charging may pause. GivHome checks again and can resume within the session once the readings are fresh and the safety checks pass. If you stopped charging yourself, it respects that stop.

## Why might only one battery start?

GivHome accounts for household demand. When Wallbox confirms the car is idle and Octopus shows no active or imminent smart slot, GivHome can use more of the available power for the batteries. During a smart slot it leaves room for the car. The All in One gets priority. Venus can use the remaining capacity. If a large appliance switches on, charging can reduce or pause.

The **15.9 kW import budget applies only to Power Up**. A lower configured site limit takes precedence. Brief spikes are possible.

If neither battery starts, check that the session is joined, the batteries are below target, the Gateway and battery readings are current, and no stop, pause or export is active. GivHome can stop early to allow time for the equipment to respond. Check the session terms in Octopus before planning extra use.

[Get help](../SUPPORT.md) · [All guides](README.md)
