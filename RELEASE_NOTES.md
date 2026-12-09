# ACTION REQUIRED — please review your IOG settings

GivHome 4.2.4-beta.9

## Why we are making this change

An extra EV charging slot shown by Octopus does not, on its own, confirm cheaper electricity for your home. If your car does not actually charge — for example, because it has already reached its charge limit — your home may still be charged at the normal rate.

GivHome previously used the scheduled slots to decide when to protect or charge your home batteries. That could result in battery charging at the normal rate. We are changing this to reduce the risk of unexpected costs.

## What you need to do

IOG control outside Cheap Overnight is off by default in this update, even if you previously enabled it. Review your IOG settings after updating and confirm your Cheap Overnight hours and target.

Leave the new beta checks off until the Octopus power readings and your site's load readings have been checked. Enabling the old smart-slot setting alone will not switch daytime control back on.

## What the beta checks do

The new checks look for a smart charging slot, a recent Octopus reading showing that the EV is drawing power, and a supporting site-load reading. A scheduled slot or a rise in household power alone will not start battery charging.

If charging has qualified a half-hour, grace can keep the selected battery behaviour active until that half-hour ends, subject to your grace setting. The next half-hour must qualify separately. Emergency Stop takes priority.

The Flight Log records more of what Octopus tells GivHome, including measurement times and why the checks accept or reject a half-hour. API keys, tokens and account identifiers are not included.

Cheap Overnight continues under its own settings. This beta keeps the Battery Care, AIO and Venus improvements from beta.4. It adds no Wallbox integration and does not take over EV charging. The default Octopus polling interval remains 120 seconds; your saved interval is preserved.

## Charge Cap in beta.9

GivHome now reads Charge Cap from Octopus. It does not change it or control your EV. Outside Cheap Overnight, new bonus battery control requires Charge Cap to be enabled as well as the existing charging checks.

If you turn the cap off for a longer journey, your EV can continue under your Octopus settings. GivHome withholds new bonus battery control because it cannot verify the remaining cheap allowance. This does not mean every cap-disabled slot is expensive.

After cap confirmation or recovery, GivHome waits for a newer EV power measurement. Already-qualified half-hour grace and Cheap Overnight remain independent of this new check.

## What still needs checking

Automated tests use simulated readings. We still need to check live Octopus reporting and confirm the billing treatment with Octopus in writing. This beta does not guarantee a discounted household rate.
