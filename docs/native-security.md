# Native dependency security

CI rejects unexpected native binaries committed to source, audits npm
dependencies, verifies npm registry signatures, scans installed npm packages
before running dependency lifecycle scripts, and scans the built extension
before uploading it. The extension's PDF.js WebAssembly assets are generated
from dependencies and scanned in the build output, not committed to source.

Registry signatures and npm integrity checks are not a proof that a package is
safe. There is currently no committed npm lockfile, so the resolved dependency
set is not guaranteed to be identical across builds. ClamAV uses current
signatures and size/recursion limits. CI does not scan your local machine or
the separately installed native Enhancer environment.

If antivirus flags a file, keep it quarantined and record its path, detection
name, and SHA-256 if safely accessible. Do not whitelist the repository or
restore a flagged file merely because CI passes. Report the package/version
and operating system alongside the detection.
