# Phase 9 status: local foundation only

Release packaging and VPS deployment are deferred at the user's request. The interface needs further design work before release preparation. No installer was built and no server configuration was changed remotely.

A read-only SSH check identified the existing VPS as Ubuntu 24.04.4 LTS. Local development remains the current target.

Recovery groundwork now includes authenticated encrypted bundles, SQLite snapshots, profile identity checks, exclusive profile locks, and preservation of the previous profile during restore. This is a developer foundation, not a finished backup/restore workflow: settings screens, an operator restore command, crash recovery guidance and a broader restore drill are still pending. Do not use it as the sole backup strategy for live school data.

Local restore requires the original OS account and device confirmation. It refuses another profile's identity and refuses to roll back pending work unless explicitly requested. An interrupted process can leave `scholar-profile.lock`; remove it only after verifying Scholar and all recovery processes are closed. A `scholar-restore-in-progress.json` marker requires manual recovery review before reopening the profile. Existing profile files are retained in the reported `pre-restore-*` directory.

Validation: syntax and TypeScript checks passed. Two recovery tests passed, covering wrong passwords, tampering, existing output protection, profile locking, device confirmation, encrypted snapshot restoration and preservation of the previous profile. Windows account identity checks require running these tests outside the restricted sandbox.

Next: review navigation, page density, forms, typography and green/teal styling locally. Agree the visual direction before finishing recovery screens or preparing releases.
