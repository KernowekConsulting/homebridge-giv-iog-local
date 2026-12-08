# Solar learning health — 8 December 2026

Read-only inspection of the Homebridge Pi at approximately 15:09 UTC. No configuration changes, restarts or device commands.

The retired givhome-solar-learning ledger contains 32 records (30 forecasts, one daily counter and one actual). Its last telemetry is 14 October 2026 at 15:41 UTC. The installed beta.6 has no SolarLearningObserver hook. This legacy learner is not collecting.

The enabled givhome-solar-observation foundation is active: model counts show 67,632 minutes, 810 forecasts, zero dropped records and zero storage faults. There are 12 invalid observations and 12,985 gaps in cumulative counters. Retained data contains 7,200 minute records, 260 aggregates (78 marked complete), and 79 forecasts for dates 4–9 December. No retained NDJSON parsing failures. Storage is approximately 4.3 MB in 2,047 files. Cumulative counters are not retained-data counts.

The model explicitly reports correctionsQualified=false: output constraints and complete forecast trajectories are not qualified in this foundation. Automatic control=false and qualified=false. It collects evidence, but does not currently establish predictor quality or qualified corrections. Retention is bounded; earlier raw trajectories are not all retained until 15 December.

The saved Review Solar Learning reminder confirms build 0.2.0 was installed on 13 October with 4.0.1, in observation mode. It is scheduled for 15 December 2026 at 09:08 UTC but is currently paused. Its intended assessment needs 30 valid prior days before corrections and 30 subsequent eligible evaluated days, comparing shadow MAE against original forecasts with a 5% improvement threshold. The retained legacy records cannot support that assessment by 15 December. The reminder was not changed. Do not infer a functioning legacy learner or completed accuracy assessment from the Local Learning setting being enabled.
