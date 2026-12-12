# GivHome 4.2.6 release validation

The project owner authorised GitHub and npm publication on 12 December 2026.

The Local API controller now preserves a malformed diagnostic journal and rebuilds from fresh observations. An identity or schema mismatch still blocks recovery. Separate commissioning evidence, command ownership and interrupted-action checkpoints continue to govern writes. When the controller loses a stop reply, it can make bounded zero-only retries against the expected battery and requires measured stop evidence before Eco resumes.

On the local Pi, a corrupt journal had left Venus in monitoring-only mode after a restart. The repair preserved the original journal. After fresh readings and Octopus evidence returned, Eco resumed and measured Venus supplying the house. This is a site observation of the journal fix. The unconfirmed-stop path was also exercised in a simulated replay of the original incident.

Release checks cover Node 22 and 24, native HomeKit, the packaged plugin, the dependency audit, and a runtime digest tied to the qualification record. The automated tests use loopback transports and fixtures. The record makes no claim about formal Pi resource budgets or other physical installations.
