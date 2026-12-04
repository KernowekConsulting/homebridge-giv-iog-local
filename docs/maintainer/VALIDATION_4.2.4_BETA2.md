# Venus recovery, Eco spill and observed export beta

On 3 December the Flight Log showed a Venus API error after a recovered timeout. Output shut down and fresh readings returned. Subsequent Eco plans and measured output diverged. The existing evidence cannot distinguish every blocked dispatch from a battery refusing output near its native reserve.

The recovery regression test covers a software failure mode where an uncertain stop makes the planner reject recovery before it can consume a fresh zero-power reading. A qualified Passive zero measured after the failed stop can now reconcile the session before planning. The planner still applies its existing recovery checks. A stale reading, changed identity, non-Passive mode, nonzero output or another controller cannot reconcile the stop.

The Eco replay compares the same load drop with and without a fresh Gateway/Venus pair. With 1,500 W from Venus and 600 W measured net export, the next plan caps Venus at 850 W. The earlier allocation would request 1,400 W in that scene. Dispatch continues to quantise to 50 W. The fallback meter and stale/skewed pairs retain their existing behaviour.

The observed-export fixture uses 5,921 W AIO AC, 4,991 W net grid export and 930 W household load. It requests 880 W from Venus before quantisation and projects 5,950 W net export if the AIO reaches 6,000 W. A 50 W allowance remains against measured household demand. The configured ceiling still caps the projection. The margin for export initiated by GivHome and the battery reserve settings are unchanged.

The Flight Log carries per-plan meter and battery timestamps, power and SOC, plus dispatch outcomes. It reuses normal observations. Validation is simulated and does not establish on-site performance.
