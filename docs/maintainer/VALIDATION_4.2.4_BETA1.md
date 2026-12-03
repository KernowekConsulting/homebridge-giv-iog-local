# Observed export assistance beta

When export is started outside GivHome, the coordinator could remain in Eco. Eco suppresses catch-up discharge during grid export, so Venus could remain idle while the AIO supplied both the home and the grid.

The replay uses 5,921 W AIO AC output inferred from 4,991 W net export plus 930 W load with zero solar and Venus contribution. The planner uses inverter AC output and the site meter. It exercises 730 W planned assistance with the 200 W site margin and 700 W dispatched after downward quantisation.

Assistance requires fresh Gateway meter and AIO power data, qualified Venus identity and direction, and no GivHome command owner. The existing priority policies and export cap still apply. Native Venus authority expires within 30 seconds of the oldest qualifying power observation. Simulator validation does not establish field performance.
