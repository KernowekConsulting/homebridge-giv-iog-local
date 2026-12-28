# GivHome for Homebridge

See how much charge you have left, choose how full you’d like your battery by morning and start a charge or export from Apple Home. GivHome connects Homebridge directly to a compatible GivEnergy inverter on your home network.

**[Install GivHome from npm](https://www.npmjs.com/package/homebridge-giv-iog-local)** · [What’s changed](https://github.com/KernowekConsulting/homebridge-giv-iog-local/releases/latest) · [User guides](docs/README.md)

## Trying the beta?

[GivHome Optimiser](docs/OPTIMISER.md) looks for better Agile Outgoing prices. Choose Standard to keep energy for likely home use or Aggressive if you’re willing to buy more electricity later. [Holiday Mode](docs/HOLIDAY_MODE.md) plans sales while you’re away. On a compatible All-in-One you can also [make room before a joined Power Up](docs/POWER_UP.md#make-room-before-a-power-up). These options are off by default. Leave them off to keep your current routine.

## Already using Power Up?

Update to **4.2.14 or later** for quicker recovery after a brief interruption. Version 4.2.13 fixed the session check. Versions 4.2.8, 4.2.10, 4.2.11 and 4.2.12 are deprecated on npm. The fault affected Power Up monitoring in 4.2.8 and automatic Power Up charging in the other three releases. [Check your Power Up settings](docs/POWER_UP.md).

## Get your first reading

1. In Homebridge, open **Plugins** and search for `homebridge-giv-iog-local`. Select **Install**, or **Update** if it’s already installed. Back up Homebridge before upgrading.
2. Open **GivHome** settings. Enter the **Inverter IP address** and **Inverter serial number**. For a standard local connection, leave **Inverter port** at **8899**. If you have a Gateway, use the inverter’s own details here.
3. Save and follow the Homebridge restart prompt. If you use a child bridge, make sure it’s paired with Apple Home.
4. Compare the battery level in Apple Home with a current reading from your inverter. If it’s missing or looks wrong, [check the connection](SUPPORT.md) before setting up charging or export.

You can start with just the battery reading. GivHome v4 works locally without GivTCP, MQTT or an Octopus account. Available controls depend on your inverter and firmware.

## What would you like to do?

| Task | Guide |
|---|---|
| Set a target for tomorrow morning | [Cheap Overnight and Night Target](docs/OVERNIGHT.md) |
| Keep battery energy for the house when the car charges | [Intelligent Octopus Go and optional Wallbox checks](docs/IOG.md) |
| Charge your battery during a session you’ve joined | [Octopus Power Up](docs/POWER_UP.md) |
| Add a second battery | [Marstek Venus E 3.0](docs/MARSTEK_SETUP.md) |
| Sell spare energy while you’re away | [Holiday Mode](docs/HOLIDAY_MODE.md) |
| Plan around tomorrow’s sunshine | [Predicted Solar](docs/PREDICTED_SOLAR.md) |
| Look back at your energy use | [Eve graphs](docs/EVE_GRAPHS.md) |

## About this repository

The current stable plugin is **v4**. Install through Homebridge to get the stable release. Developers can browse the [v4.2.13 source](https://github.com/KernowekConsulting/homebridge-giv-iog-local/tree/v4.2.13) or choose a tag from [Releases](https://github.com/KernowekConsulting/homebridge-giv-iog-local/releases).

The v3 line uses Apache-2.0. The v4 line uses GPL-3.0-or-later. See [trade marks](TRADEMARKS.md) for use of the GivHome and Kernowek Consulting names.

GivHome relies on the readings your equipment supplies. Check your tariff, battery reserves and permitted export limit before enabling automation.
