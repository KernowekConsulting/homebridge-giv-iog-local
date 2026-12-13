# GivHome 4.2.7 release validation

The project owner authorised GitHub and npm publication on 13 December 2026.

This patch applies to already authorised Venus Local API scheduled charging when a site import ceiling is configured. It uses the existing independently timestamped Gateway meter sample if topology is delayed and can use a fresh, verified single-AIO grid reading as a fallback. It rechecks headroom before sending a command, bounds the device lease, and preserves the scheduled end. Charging authority, including IOG qualification, comes from the existing schedule controls.

The resilience patch passed the source regression suite and native HomeKit checks before versioning. Release checks exercise Node 22 and 24, the packaged plugin, and loopback or fixture cases for stale and mismatched readings, lower headroom, and deadline expiry. No physical installation or formal Pi resource qualification is claimed for this build.
