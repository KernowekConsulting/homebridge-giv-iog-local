# Charge your home battery during Octopus Power Up

**Local test build.** The standalone option isn’t in 4.2.14. If you already charge a GivEnergy All in One and Venus together, keep your existing settings.

Join each session in Octopus. GivHome checks which sessions you’ve joined and can charge towards 100% during those times. You don’t need to create a separate schedule. Check the terms of your session in Octopus before planning extra use.

## One GivEnergy inverter

You can use this option without a smart EV tariff, Wallbox, Gateway or Marstek battery. It uses the same checks as timed charging on supported single-phase All in One, AC-coupled and Hybrid inverters. Monitoring alone doesn’t mean your inverter supports charging commands.

1. In **GivHome Setup**, check **Maximum battery charge power (kW)** against your inverter’s maximum AC draw. A low value here could leave too little room for other appliances. Check that local polling and appliance control are enabled.
2. Open **Octopus Power Up** and select **Charge my GivEnergy battery during joined Power Up sessions**. Enter your Octopus API key and account number. If you already read smart slots, GivHome uses those account details.
3. Confirm whole-home metering only if your inverter’s grid and load readings cover the entire property, including the EV charger. Use one eligible electricity meter. Leave this option off for partial metering, parallel inverters or other independently controlled storage.
4. Enter the site import limit in watts, up to 15,900 W. Allow for one EV charger up to 7.4 kW. Only select **There is no EV charger at this property** if you have none. A car that’s unplugged or already full still counts as having a charger. Larger or multiple chargers aren’t supported.
5. Save and follow any Homebridge restart prompt. During the session, check the battery’s actual charging power.

GivHome allows 200 W of headroom and reserves 7.4 kW for the charger unless you’ve confirmed there isn’t one and smart slots are off. It waits if it can’t fit the full configured charge rate. Brief spikes are possible. Software checks don’t replace electrical protection.

## GivEnergy with an optional Venus E 3.0

Use the existing paired option instead of the standalone option. This needs a single 6 kW CH All in One, a GivEnergy Gateway and a [commissioned Marstek Venus E 3.0](MARSTEK_SETUP.md) using the Local API with site coordination enabled. Check that the battery check shows **Ready**. Use one eligible meter and one EV charger up to 7.4 kW.

1. Follow [Set up smart slots](IOG.md#set-up-smart-slots). Choose **Charge towards the IOG target**. Only confirm that Home/Load includes the EV charger if you know it does. A Wallbox sign-in is optional.
2. Under **GivHome → Intelligent Octopus Go**, select **Charge both batteries during joined Power Up sessions**. Save and follow any restart prompt.
3. Check each battery’s charging power. GivEnergy gets priority and Venus can use the remaining capacity. They may start at different times.

When Wallbox confirms the car is idle and Octopus shows no active or imminent smart slot, the paired setup can use more power for the batteries. During a smart slot it leaves room for the car. Losing contact with Venus won’t switch on standalone control.

## What if the car is full?

A planned smart slot alone won’t start an IOG top-up. A separately verified Power Up session can still charge your home battery while the car is idle. The 15.9 kW import budget applies only to Power Up. A lower site limit takes precedence.

## What if I’ve joined two sessions in a row?

If you’ve joined 14:00–15:00 and 15:00–16:00, GivHome can continue through 15:00. It won’t bridge a gap under Power Up. [Cheap Overnight](OVERNIGHT.md) takes priority in its own window.

## Why hasn’t charging started?

Check the session in Octopus, battery level, meter readings, available power and any existing charge, pause or export settings. Standalone Power Up won’t arm other stored charge slots. Stale readings can pause charging. GivHome can resume after fresh checks within the session. It honours a manual stop and allows time for the inverter to stop before the end.

[Get help](../SUPPORT.md) · [All guides](README.md)
