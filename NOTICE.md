# Upstream provenance

This private Andornaut fork imported `@gotgenes/pi-subagents` **27.0.0** from:

- Repository: `gotgenes/pi-packages`
- Package directory: `packages/pi-subagents`
- Release commit: `2d621365b4b25892e9286837da81d74a0572f752`
- Release tag: `pi-subagents-v27.0.0`
- Upstream package tree: `5411b0fa6245ee1a970a99de2867dd942c0643f4`

The package was extracted with `git filter-repo --subdirectory-filter`.
The imported root tree hash was verified to equal the upstream package tree hash before the first push.
The `upstream-v27.0.0` tag identifies that imported tree.
Subtree filtering rewrote commit hashes; it did not change the imported source tree.

The Gotgenes package describes itself as a hard fork of `tintinweb/pi-subagents`.
The original MIT license and its `Copyright (c) 2026 tintinweb` notice are preserved in `LICENSE`.
Upstream package history, changelog, and historical design documents are retained for attribution and auditability.

Andornaut's changes are tracked separately from `upstream-v27.0.0`.
This repository is private and the package is marked `private: true`; no npm publication is planned.
Installation, if approved after review, must use the reviewed Andornaut Git revision through `ansible-ctrl`, not the upstream npm package.
