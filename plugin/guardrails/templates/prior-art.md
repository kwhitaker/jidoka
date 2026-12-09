<!-- Replace each question marker below with its answer, then delete this comment. The readiness check refuses the file while a marker is left. -->
# Prior art in this repo

This page completes the generic prior-art rule. The team adopts that rule by keeping this page.

## Search first

- **Framework:** {{? framework: Which framework or SDK is this repo built on, and at which major version? }}
- **Where to search:** {{? framework-docs: Where does an agent search that framework's reference and examples? }}

## Shared code

- **Folders:** {{? shared: Which folders hold shared components and helpers that an agent must search before it writes new ones? }}

## Registry

- **Package fields:** {{? registry: Which command reads a package's fields from the registry for this repo's package manager? }}
- **Installed framework version:** {{? framework-version: How does an agent read the framework version installed in this repo? }}

## Decisions

- **Approver:** {{? approver: Who answers a package proposal? }}
- **Accepted licences:** {{? licences: Which licences does the repo accept without asking, if they differ from the generic red-flag list? }}
- **While waiting:** {{? stop: Does the slice stop and wait for the answer to a package proposal, or does it block the slice? }}
