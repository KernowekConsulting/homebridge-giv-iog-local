# Help with GivHome

## What did you expect to happen?

| What you saw | Check first |
|---|---|
| No battery reading in Apple Home | Check the inverter’s address, serial number and Homebridge connection. The Gateway has its own address. [Check setup](README.md#get-your-first-reading). |
| A smart slot appeared but the battery didn’t charge | Was the car taking power? Check Charge Cap, Home/Load and any Wallbox connection. [Check a smart slot](docs/IOG.md#what-to-look-for-during-a-smart-slot). |
| Only one battery charged during Power Up | Check the joined session time, available import capacity and each battery’s power. [Check Power Up](docs/POWER_UP.md). |
| Night Target is on but the battery is idle | The slider saves a percentage. [Check your overnight hours](docs/OVERNIGHT.md). |
| Venus is connected but showing 0 W | Check its charge level, reserve, operating mode and the result of the [battery check](docs/MARSTEK_SETUP.md). |

If you need to stop a GivHome action, use **Emergency Stop** and check the actual power readings on the equipment. Turning off **Enable battery controls** also disables Emergency Stop. Other apps and inverter schedules can still act independently.

## Ask for help

[Open a GitHub issue](https://github.com/KernowekConsulting/homebridge-giv-iog-local/issues/new) with the time and time zone, what you expected and what you saw. Include your GivHome, Homebridge and Node.js versions, inverter model and any optional equipment involved. A few relevant Homebridge log lines before and after the event are useful.

GitHub issues are public. Remove passwords, API keys, tokens, account and meter numbers, serial numbers, addresses and other personal details. Please don’t upload your full configuration or an unedited Flight Log. For security concerns, follow the [security guidance](SECURITY.md).
