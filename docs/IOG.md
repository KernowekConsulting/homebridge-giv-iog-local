# Intelligent Octopus Go

When Octopus starts charging your car, your home battery can see it as another household appliance. GivHome can pause discharge or charge your home battery during a qualifying smart slot. Octopus still controls the car.

**A slot in the Octopus app is a plan.** If the car has reached its limit and draws no power, the plan alone won’t start a new bonus battery charge. [Cheap Overnight](OVERNIGHT.md) and [Power Up](POWER_UP.md) have their own rules.

## Set up smart slots

1. In Homebridge, open **Plugins → GivHome → Intelligent Octopus Go**. Select **Read Intelligent Octopus Go smart slots**. Enter your Octopus Energy API key and account number.
2. Select **Protect the home battery during smart slots**. Under **Home-battery behaviour**, choose **Pause discharge** to keep energy for the house, or **Charge towards the IOG target** to top up. For a top-up, set **IOG battery charge target (%)**. Changing Night Target later won’t change this value.
3. Check that **Charge Cap** is on in the Octopus app. GivHome reads this setting. It won’t change it for you.
4. Check whether your GivEnergy **Home/Load** reading includes your EV charger. When your car starts charging, look for a corresponding rise in Home/Load. Grid import alone can be misleading because solar and batteries can supply some of the power. If you’re unsure, leave the confirmation off and check your meter arrangement with your installer.
5. Once confirmed, select **GivEnergy Home/Load includes the EV charger** and **Enable IOG control outside Cheap Overnight**. Save and follow any restart prompt.

You can use these checks without a Wallbox account. If all you want is your usual overnight charge, [set up Cheap Overnight](OVERNIGHT.md).

## Wallbox

**If your BMW is plugged in but already full**, Wallbox can help GivHome check whether charging has actually started. This optional setting needs one CH All in One, one charger on your myWallbox account and **Charge towards the IOG target** selected above.

1. Open **Plugins → GivHome → Wallbox**. Use HTTPS where available. Only use HTTP on a trusted home network.
2. Enter your myWallbox email and password. Select **Connect Wallbox** and look for **Wallbox connected**. If you used the seven-day trial, reconnect here.
3. Return to **Intelligent Octopus Go**. Select **Wallbox battery control for Intelligent Octopus Go** and save. Follow any restart prompt.
4. Reopen **Wallbox** and select **Check status**. Look for **Battery control is enabled in settings**. Connecting your account alone leaves the option off.

GivHome checks charging progress alongside Octopus and Home/Load readings. It can’t read the BMW’s battery percentage or change its timer. Keep your existing timer while you check your first sessions. If Wallbox disconnects with this option enabled, GivHome holds off starting a new bonus charge.

## What to look for during a smart slot

- **The car starts charging.** The battery may briefly supply the car while readings arrive. GivHome needs current Octopus charging information, Charge Cap confirmation and a matching Home/Load reading. If Home/Load is too old, GivHome checks again when a fresh reading arrives.
- **The car starts and stops almost immediately.** A brief draw may finish before the checks complete. The home battery may stay idle.
- **The car stops partway through a confirmed half-hour.** With extra protection enabled, the selected behaviour can continue within that half-hour. For example, if charging stops at 14:12, even 30 minutes of extra protection can only take you to 14:30. The next half-hour needs fresh confirmation.
- **Your usual cheap hours begin.** If enabled, Cheap Overnight takes over with its own target.

These checks can’t confirm the rate on your bill. If the result surprises you, [check what happened](../SUPPORT.md) before changing your settings.

[All guides](README.md)
