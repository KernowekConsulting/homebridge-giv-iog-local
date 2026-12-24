# 4.2.11 validation scope

This release changes Wallbox sign-in and setup guidance. The 4.2.10 battery control policy is unchanged. Test the browser and server together with mocked Wallbox responses, private HTTP, HTTPS, public HTTP refusal, expired or modified requests, replay, unavailable randomness and control disabled. Verify source and packed tests with Node 22 and 24 and native HAP. The local setup patch on 4.2.10 produced a live inactive charger reading. No physical charging or billing validation is claimed.
