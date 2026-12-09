# Comment rubric

The default is no comment. A comment earns its place only when the reason for the code is not visible in the code. A comment that is true and well written is still not worth keeping when the code already says the same.

Read the code around a comment before you judge it. Do not judge from the comment alone.

## Keep

Keep a comment when it gives one of these, and the reader would otherwise get it wrong:

- A hidden constraint: a rule from outside the code that the code must meet.
- A workaround, with its cause.
- A non-obvious invariant, or an order that matters.
- A surprising choice, with the reason for it.
- The unit or the origin of a magic number.
- A quirk of an outside system, such as a browser, a library or a database.

## Cut to one line

Suppose a comment passes the keep list but runs longer than it needs to. Cut it to one line of plain English. State the constraint and nothing else. Leave out the story and "note that".

## Delete

Delete a comment that does any of these:

- Restates what the name, the type or the next lines of code say.
- Names an issue, a PR, a review or a ticket.
- Tells the history, such as "changed from X" or "an earlier version did Y".
- Holds dead code.
- Draws a divider or a section banner.
- Is a TODO with no owner that the repo's rules accept.
- Speaks to a reviewer, or argues that the change is correct.
- Contradicts the code.

## Examples

Keep. The reason is not visible in the code:

```ts
// The API counts pages from 1, but the table counts from 0.
const apiPage = tablePage + 1;
```

Keep. A workaround, with its cause:

```ts
// Safari fires blur before click, so the menu closes first. Delay the close one tick.
setTimeout(closeMenu, 0);
```

Cut to one line. Before:

```ts
// We need to be careful here because the server may return the
// items in any order, and so we sort them by id before we compare
// them, which is what makes the comparison stable.
```

After:

```ts
// The server returns items in any order, so sort by id before comparing.
```

Delete. It restates the code:

```ts
// Loop over the users and add each name to the list
for (const user of users) names.push(user.name);
```

Delete. It names a review and tells history:

```ts
// Changed from a Map to an object after review feedback on PR 214
const cache: Record<string, Item> = {};
```

Delete. Dead code and a banner:

```ts
// ---------- helpers ----------
// const legacyTotal = items.reduce((sum, item) => sum + item.price, 0);
```

## How to judge `comments-added.txt`

The gate's comment check writes `comments-added.txt` in the slice's state folder (`jidoka dir`). It lists each comment that the slice added, one per line. A comment in a directive form (a lint disable, a type-check ignore and similar) is not listed.

Each line has one of two forms:

- `BAD  <reason> | <file>:<line>: <comment text>`. The check already found a fault. The reason is one of: names an issue, a PR, or a review; divider or banner; commented-out code. Delete the comment.
- `OK   <file>:<line>: <comment text>`. The check found no fault. This is not a keep. Judge the comment by this rubric.

The text is cut to 180 characters and joined on one line. Open the file at the line to read the whole comment and the code under it.

Give one verdict for each comment, with the reason in one short phrase:

- `keep`: the reason is not visible in the code. Say which item of the keep list it matches.
- `cut to one line`: the comment is worth keeping but too long. Give the one-line text.
- `delete`: say which item of the delete list it matches.

## When torn

- Between delete and cut to one line: delete.
- Between keep and delete: ask whether a competent developer who reads the code without the comment would probably break something or be misled. If not, delete.
- Leave tool directives alone.
- Do not change the style of a kept comment.
