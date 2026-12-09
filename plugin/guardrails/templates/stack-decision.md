<!-- Replace each question marker below with its answer, then delete this comment. The readiness check refuses the file while a marker is left. -->
# Stack decision: {{? area: Which source area does this record cover, as a path such as a folder? }}

- Deciders: {{? deciders: Who made this decision? }}
- Date: {{? date: On what date was this decision made, as YYYY-MM-DD? }}
- Status: {{? status: Is this record a draft or accepted? }}

## Context

{{? problem: What goes wrong in this area when no choice of libraries is recorded? }}

## Packages this area imports

{{? imports: Is this the full list of packages the area imports today, and which entries are missing or wrong? }}

## One library per job

Each job has one library, never two. Delete the rows that do not apply. Add rows for jobs that are not listed.

| Job | How we do it here | Package or shared component |
| --- | --- | --- |
| Dialogs and popovers | {{? job-dialogs: How does this area build dialogs and popovers? }} | {{? job-dialogs-package: Which package or shared component does that job use? }} |
| Menus | {{? job-menus: How does this area build menus? }} | {{? job-menus-package: Which package or shared component does that job use? }} |
| Form controls and validation | {{? job-forms: How does this area build form controls and validate them? }} | {{? job-forms-package: Which package or shared component does that job use? }} |
| Data fetching and server state | {{? job-data-fetching: How does this area fetch data and hold server state? }} | {{? job-data-fetching-package: Which package or shared component does that job use? }} |
| Client state | {{? job-client-state: How does this area hold state that does not come from a server? }} | {{? job-client-state-package: Which package or shared component does that job use? }} |
| Routing | {{? job-routing: How does this area route between views? }} | {{? job-routing-package: Which package or shared component does that job use? }} |
| Styling | {{? job-styling: How does this area style its output? }} | {{? job-styling-package: Which package or shared component does that job use? }} |
| Icons | {{? job-icons: How does this area show icons? }} | {{? job-icons-package: Which package or shared component does that job use? }} |
| Dates | {{? job-dates: How does this area parse, format and compute dates? }} | {{? job-dates-package: Which package or shared component does that job use? }} |
| Tables and lists | {{? job-tables: How does this area build tables and long lists? }} | {{? job-tables-package: Which package or shared component does that job use? }} |
| HTTP server | {{? job-http-server: How does this area serve HTTP requests? }} | {{? job-http-server-package: Which package or shared component does that job use? }} |
| Database access | {{? job-database: How does this area read and write the database? }} | {{? job-database-package: Which package or shared component does that job use? }} |
| Logging | {{? job-logging: How does this area write logs? }} | {{? job-logging-package: Which package or shared component does that job use? }} |

## Import boundary

{{? boundary: Which code may import the low-level primitives directly, and what must all other code import instead? }}

## Verdict per package

Add one row for each package. The verdict is one of: use, use with limits, replace, do not add.

| Package | Verdict | Limits |
| --- | --- | --- |
| {{? verdict-package: Which package does this row judge? }} | {{? verdict: Is the verdict use, use with limits, replace, or do not add? }} | {{? verdict-limits: What limits apply to this package, or are there none? }} |

## Code not yet migrated

{{? migration: What must a change do with code that predates this decision, such as leave it or move it when touched? }}

## Considered alternatives

{{? alternatives: Which other choices did the team consider, and why was each rejected? }}
