# Prior art

Look for existing code before you write a general-purpose mechanism. A repo that has its own version of this rule points to it in the config, and that version wins. This file is the fallback.

## What counts

A **general-purpose mechanism** is code that would work the same in any app. Examples: request caching, retry and backoff, state stores, browser persistence, socket clients and reconnects, drag and drop, file upload, date math, parsing, form validation, virtualised lists.

A mechanism counts when it is one part of a larger feature. A UI component counts too.

## Before you write

List each mechanism the change needs in your plan. Give each one a source:

- the main framework or SDK
- this repo
- an installed package
- a new package
- hand-rolled

## Where to look, in order

1. **The framework or SDK the repo is built on.** Search its reference and examples first. Prefer an option or an extension point to a parallel mechanism. The repo's prior-art page names the SDK and where to search.
2. **This repo.** Search the shared components and helpers. The repo's prior-art page says which folders hold them.
3. **Installed packages.** Read the manifest and use the package that does the job. Keep one package per job.
4. **A new package.** Write a package proposal, ask, and stop.
5. **Hand-roll.** Only when the person chooses it, or when you found no candidate. Then write a prior-art note.

## Package proposal

Write one for each candidate package that is not installed. Ask the person, and stop work on that mechanism until they answer. Do this even when you recommend against the package.

Fill every field from a registry command. Write "not checked" when the command fails. Copy numbers as the command returns them. Never estimate one.

```md
**Package proposal: `<name>`**
- **Need:** <the problem, in one sentence, not the package>
- **Replaces:** <the code we would not write, rough size>
- **Overlaps installed:** <installed package with the same job, or "none">
- **Overlaps framework:** <the framework API with the same job, or "none">
- **Version and stability:** <version>, <stable | pre-1.0 | experimental | beta>
- **Last publish:** <date from time.modified>
- **Weekly downloads:** <n from the downloads command>
- **License:** <license>
- **Framework fit:** <peer range> against the repo's framework version <version>
- **Direct dependencies:** <names>
- **Alternatives:** <other packages and why not>; hand-roll: <rough size and what we would build>
- **Red flags:** <every flag below that applies, or "none">
- **Recommendation:** add | hand-roll, in one sentence
```

Weekly downloads come from `curl -s https://api.npmjs.org/downloads/point/last-week/<name>`. The other fields come from the package manager the repo uses.

| Package manager | Command |
|---|---|
| npm | `npm view <name> <field>` |
| pnpm | `pnpm view <name> <field>` |
| yarn 2 and later | `yarn npm info <name> --fields <field>` |
| yarn 1 | `yarn info <name> <field>` |
| bun | `bun info <name> <field>` |

The fields are `version`, `time.modified`, `license`, `peerDependencies` and `dependencies`. Some managers print an error for a field the package does not have. Write "none" for that field.

## Red flags

List each one that applies. A red flag does not block a package. The person decides.

- No publish in 12 months, or the package is deprecated.
- A license other than MIT, Apache-2.0, BSD or ISC.
- A peer range that excludes the repo's framework major version.
- Pre-1.0, or "experimental" or "beta" in the version or the docs.
- It overlaps an installed package or the framework.
- More than 5 direct dependencies.

## Prior-art note

Write one for each hand-rolled mechanism. Put it in your summary and at the top of the PR description, so the reviewer reads it before the code.

```md
**Prior art: hand-rolled `<path>`**
- **Does:** <one sentence>
- **Considered:** <the APIs and packages you checked and why not, or "no candidate found" and the searches you ran>
- **Decided by:** <the person who chose to hand-roll, or "no candidate found">
- **Missing compared with <closest candidate>:** <features it has and ours lacks, or "none">
```

## Shared style

Before you write a component, look for one with the same job and use it. When a second surface needs a look that one component already has, move that component to the shared location and use it in both places. Never copy the class list or the styles.

## Reminder

When you create a new source file above a size threshold, a hook reminds you of this rule. The config sets the threshold. The reminder does not block the write.
