# How full would you like the battery by morning?

Open **GivHome** in Homebridge. Under **Cheap Overnight**, check the start and end times against your tariff. For example, if your usual cheap hours run from 23:30 to 05:30, enter those times. Select **Enable Cheap Overnight**, check your **Configured charge target (%)**, then save.

If you also use a [Marstek Venus](MARSTEK_SETUP.md), select **Cheap Overnight for Venus** in **Marstek Integration** to include it.

## Change tomorrow’s target in Apple Home

Select **Show Night Target in Apple Home** in GivHome and save. In Apple Home, open **Night Target** and move the slider. If you choose 80%, you’re asking GivHome to aim for 80% during Cheap Overnight. The battery’s current level is shown separately.

Apple Home treats the slider like a dimmer. It stays on because it holds your choice. Check any scenes that adjust all your lights. They may change Night Target too.

Changing Night Target won’t start a charge straight away or change your [IOG target](IOG.md), timed Charge tiles or [Power Up](POWER_UP.md) target.

## Give the battery more time to charge

**Battery Care** adjusts the overnight rate to the energy needed and the time left. Choose **Gentle**, **Balanced** or **Strong**. If you’re unsure, start with **Balanced**.

If you regularly miss the target, check the start and end times, battery limits and whether each battery was taking power. Charging can slow near full. A target is a request, and the battery decides how much power it can accept.

## Leave room for sunshine

Set up [Predicted Solar](PREDICTED_SOLAR.md) first. Under **Solar-Aware Cheap Overnight**, choose your forecast bands in kWh and the battery percentage you’d like for each band. Enable the feature and save.

With the Home switch on, GivHome uses the forecast to choose a level up to your normal Night Target. For example, if Night Target is 80% and your sunny-day setting is 60%, a sunny forecast can lower the overnight target to 60%. With the switch off or no usable forecast, GivHome uses your normal Night Target.

[All guides](README.md)
