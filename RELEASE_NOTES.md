# ACTION REQUIRED — please review your IOG settings

GivHome 4.2.5

## Why we are making this change

An extra EV charging slot shown by Octopus IOG no longer, on its own, confirms cheaper electricity for your home. If your car does not actually charge — for example, because it has already reached its charge limit — your home will still be charged at the normal peak rate.

The IOG slot is now ONLY A BONUS for the home when the EV is actually charging, even with a wall-box interface only.

GivHome previously used the scheduled slots to decide when to protect or charge your home batteries. That could result in battery charging at the peak rate. We are changing this to reduce the risk of unexpected costs.

## What you need to do

IOG control outside Cheap Overnight is **off by default** in this update, even if you previously enabled it. Review your IOG settings after updating and confirm your Cheap Overnight hours and target.

Only turn IOG in GivHome back on when you are satisfied you understand the changes.

## What the checks do

The new GivHome checks look for a smart charging slot, a recent Octopus reading showing that the EV is drawing power, and a supporting site-load reading. A scheduled slot or a rise in household power alone will not start battery charging.

If charging has qualified a half-hour, grace can keep the selected battery behaviour active until that half-hour ends, subject to your grace setting. The next half-hour must qualify separately. Emergency Stop takes priority.

Cheap Overnight continues under its own settings. The default Octopus polling interval remains 120 seconds; your saved interval is preserved.

## Small improvements in 4.2.5

- GivHome rechecks charging as soon as a fresh supporting Home/Load reading arrives. It no longer waits for another Octopus poll to use that reading. All existing checks remain in place.
- IOG battery-charge cleanup begins 30 seconds before the qualified end, allowing time to stop and verify the inverter before the next half-hour. Battery charging may therefore finish slightly early. An unresponsive inverter can still delay stopping.
- The cutoff timer is restored after a restart, and uncertain cleanup is retried. Cheap Overnight continues under its own settings.

This software does not guarantee a discounted household rate.
