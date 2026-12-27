# Holiday Mode

Going away? Give GivHome your dates and an estimate of what the house will use. It keeps energy for the home and looks for the best paying half-hours to sell the rest.

Holiday Mode is off by default. This beta supports the GivEnergy CH All-in-One with timed export and a slot target. It needs Cheap Overnight, local control and a Homebridge clock set to Europe/London. You don’t need a second battery.

## Before you go

1. Check Cheap Overnight, your morning target, battery capacity, discharge power and permitted export limit. Holiday Mode leaves your morning target alone.
2. Enter your details once under **Octopus account**. GivHome checks your tariffs when you open settings or change those details. It fills empty Holiday Mode fields and, for Agile Outgoing, Profit Guard too. Check the result and save. If you change tariff, reopen settings and review any differences. Your existing choices are kept.
3. Open **Holiday Mode** and enable it. Enter a UK time and date for leaving and returning, for example **10:30 06/01/2027** and **16:00 20/01/2027**. Existing whole-day trips still include their last day. The return time will show as midnight the following morning.
4. Enter the average watts used by appliances that stay on, such as your fridge and router. For example, 240 W over 18 hours needs 4.32 kWh. GivHome also keeps the higher of your holiday and evening reserves, plus the evening safety margin.
5. Check the round-trip efficiency and extra margin. Save and follow the Homebridge restart prompt. Try a day at home before relying on it while away.

## What happens each day

Cheap Overnight, Battery Care, Intelligent Octopus Go and Power Up keep their usual rules. Holiday Mode takes the place of automatic export plans during your dates. Your usual plans resume at your return time. Holiday sales allow two minutes for the inverter clock. To finish early, turn Holiday Mode off in settings and save, or use the optional Home switch.

GivHome compares published prices from the end of Cheap Overnight to the start of the next overnight window. It ranks half-hours by export price, preferring later times for a tie. It keeps energy back for better prices and checks the battery reading again before selling. Solar counts when it has reached the battery. The plan assumes the GivEnergy battery may have to carry the home on its own.

For example, replacing 1 kWh sold at 86% round-trip efficiency takes about 1.16 kWh of overnight electricity. At 7.619p/kWh the export rate must beat 8.86p/kWh, rounded, plus any margin you choose. GivHome uses the highest published price in the next overnight window. A negative purchase price counts as zero. The margin can allow for battery wear. Actual efficiency, household demand and weather vary.

## When GivHome waits

- The planner reads Octopus standard unit rates for fixed or variable prices and can use the IOG night rate for 23:30–05:30. It needs complete replacement prices. If tomorrow’s import rates haven’t appeared yet, it waits. Agile export uses the continuous published period so far. Special account credits, unsupported tariff codes and bespoke pricing need separate review.
- Missing or conflicting prices, stale telemetry, protected charging periods and competing commands prevent a new sale. Prices refresh in the background. After 15 minutes without fresh prices, the planner stops its own export.
- Leave the inverter’s export windows empty. GivHome won’t overwrite a saved export schedule or start while charging or pause controls are armed. With [advance sales before a Power Up](POWER_UP.md#make-room-before-a-power-up) enabled, GivHome can lower the export request to allow for solar. Otherwise it waits if maximum battery power plus current solar could exceed your grid limit.
- Each export finishes at least two minutes before the half-hour boundary on the inverter clock. A battery target limits each sale. Manual commands keep their existing controls. Emergency Stop remains available.
- Look for **Holiday Mode** in Homebridge logs. A request describes a plan. Check actual export at the grid meter for earnings.

The estimate covers the extra electricity needed to replace what you export. It excludes standing charges, battery wear and any change to your other consumption. This mode doesn’t schedule additional grid purchases or trade the Venus battery independently.

## Optional Venus support

You can use Holiday Mode with the All-in-One alone. To share the load, select **Use Venus to power your home**. You can leave **Reserve and efficiency** closed to use the defaults on a new setup. If you’ve already set up a Venus E 3.0 with battery control, the Local API and a GivEnergy Gateway, you can also select **Let Venus cover the home while away**. This option is off by default. It needs one All-in-One and a successful Venus battery check.

When there’s a profitable sale ahead, Venus gives priority to the home. It follows measured demand, so a quiet house won’t receive a fixed discharge all day. The All-in-One picks up the difference where it can. During a sale, Venus backs off as the site approaches its export limit. Your usual charging and protection rules still take priority.

- **Keep the normal reserve** by leaving the extra reserve box blank. This is the starting point we recommend.
- **Use a different reserve** only if you’re comfortable keeping less energy back. A value here replaces the evening and holiday reserves and their margin during verified dual operation. The All-in-One keeps at least its configured site reserve or 4%, whichever is higher. Venus keeps at least its site reserve or 12%, whichever is higher. GivHome doesn’t change either battery’s hardware limits.
- **Check both efficiency figures.** Sales relying on Venus must beat the replacement price for the less efficient battery, plus your chosen margin. At 7.619p/kWh and 78% efficiency that means more than 9.768p/kWh before any extra margin.

GivHome uses measured Venus output and remaining usable energy when estimating how much of the household demand it can cover. Higher demand can reduce a sale. Loss of the required readings ends an export relying on Venus. The ordinary Holiday Mode planner can still sell energy when the All-in-One can cover the home independently.

There’s no daily export quota. A smaller sale at a good price may be worth more than a larger sale later. Check total grid export separately from timed battery sales, especially on sunny days.

## Apple Home Controls

Choose any of these in **Apple Home Controls**. All four start hidden. Save and follow the Homebridge restart prompt.

- **Holiday Mode** is a switch. The saved trip starts automatically. Turn it on to leave early or off to end the trip early. The switch can stay on between sales. Changing the dates sets up a new trip.
- **Free Electricity** shows when a Power Up session you joined is live. Enter your details once under **Octopus account**.
- **Smart Charging** shows when GivHome has confirmed EV charging in a smart slot, including any qualifying grace. A planned slot alone won’t trigger it.
- **Profitable Export** shows when today’s current daytime price covers overnight replacement, battery losses and your extra margin. It uses your holiday rates during a trip and prefers Profit Guard rates otherwise.

The three sensors can trigger Home automations. They don’t issue commands or confirm actual battery power. An off sensor can also mean that data is unavailable.
