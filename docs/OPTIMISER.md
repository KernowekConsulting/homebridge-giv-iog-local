# GivHome Optimiser

The Optimiser helps you decide when to sell spare battery energy. If you’re usually at home, start with **Standard**. Leave it **Off** to keep your existing evening routine.

| Choice | How it works |
|---|---|
| Standard | Looks for good prices while keeping energy for the demand GivHome expects before Cheap Overnight. An unexpected change in demand can still mean buying electricity. |
| Aggressive | Can sell more when the extra income should cover buying electricity for the home later at peak rates. You might see more grid import. |
| Holiday | Uses your dates and expected home use to plan across the day. It takes over while you’re away and hands back when you return. |

**Buying back may simply mean allowing the grid to supply the house until Cheap Overnight.** Aggressive doesn’t start a peak-rate battery charge. There’s no fixed selling price. GivHome checks your rates, battery level, current demand and better prices still to come.

## Set up Standard or Aggressive

This beta is for one GivEnergy All-in-One with a serial starting CH, timed export and a slot target. Use a Homebridge clock set to Europe/London. You don’t need a second battery.

1. Check your battery capacity, power limits, export permission and Cheap Overnight times. Leave the inverter’s export windows empty.
2. Open **Evening Excess Export**. Enable it, choose a reserve and set its start time later than 16:00 and before Cheap Overnight.
3. Turn on **Agile Outgoing Profit Guard**. Check the import and export tariffs match your Octopus account. Set the round-trip efficiency and any extra margin you want.
4. Choose **Standard** or **Aggressive**, save and follow the restart prompt. Turn on Evening Excess Export in Apple Home. Turning it off also stops the everyday Optimiser from planning sales.

For a trip, use [Holiday Mode](HOLIDAY_MODE.md). It has its own switch and dates and works with either everyday choice or neither. An optional Venus can help cover the house when its readings confirm support.

## What to expect

From 16:00 until your usual evening start, GivHome checks whether it’s worth selling early. It uses recent readings and up to two weeks of half-hour home demand stored locally. It responds to changes such as cooking or heating. It checks the price again before starting and keeps a two-minute allowance for the inverter clock. Your usual evening reserve rules apply in the evening window.

Profit Guard accounts for the cost of replacing energy overnight, including battery losses. Aggressive also checks what you could pay for extra grid use and what you might lose by missing a later sale. The results depend on real demand, prices and battery performance. A return isn’t guaranteed.

You can also [make room before a joined Power Up](POWER_UP.md#make-room-before-a-power-up), including earlier in the day. If you use a compatible Axle schedule, enable **Give Axle events priority** to protect confirmed events.

## If a sale stops

Smart charging, Cheap Overnight and manual controls keep priority. Missing prices or unreliable readings can interrupt a sale. GivHome checks that its own settings have cleared, waits for fresh readings and recalculates. It allows up to three attempts in the same half-hour. It respects a manual stop.

Look for **GivHome Optimiser** in Homebridge logs. A request shows the plan. The end entry reports measured export where available and how long the readings covered. Check your meter and bill for actual earnings.
