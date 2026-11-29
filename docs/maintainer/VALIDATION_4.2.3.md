# GivHome 4.2.3 release validation

Owner authorised stable publication on 29 November 2026 after approving the release notes and changelog.

Runtime basis: published 4.2.3-beta.8 plus the local beta.9 percentage-tile request-state fix. The stable build changes version labels and release metadata; no further control algorithm changes.

Local beta.9 passed 1,043 full-suite tests and 98 packed targeted checks before Pi installation. The installed Pi files matched the staged checksums. Venus commissioning remained ready and fresh operational samples were observed after restart.

The owner reported that the Export To test ended cleanly. The live test also recorded physical export interruptions during telemetry freshness losses, followed by automatic requalification and command reacquisition. Retention of a request does not mean uninterrupted physical export. This release does not claim to eliminate those communication gaps.

Final stable source suite, native HAP, package and publication checks are recorded in the release evidence directory. New timed controls retain simulator coverage; no additional live timed-charge/export qualification is claimed here. Formal paired 72-hour hardware resource qualification is not claimed.

Release acknowledgements use the verified upstream spelling dewet22.
