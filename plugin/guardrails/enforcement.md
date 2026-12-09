# Enforcing a code convention

A convention that lives only as prose does not fail the gate, so it drifts. Agents write most of the code in a slice, and they follow what a check tells them. Turn every convention you rely on into a check. Use the cheapest mechanism that can express it.

If the repo has its own version of this rule, the repo's config points at it and the repo's version wins. This file is the fallback.

## The ladder

Start at step 1. Move down only when the step above cannot express the rule.

1. **A compiler option or a lint rule that already exists.** Look at the strict options of the compiler and at the rules in the plugins the repo already installs. Prefer changing an existing rule's options to adding a rule.
2. **A configuration-only restriction.** Restricted-syntax and restricted-import style rules take a pattern and a message. They cover most "do not write this" rules with no rule code.
3. **A test.** Use a test for rules about behaviour, such as permissions or data shape across a boundary.
4. **A custom lint rule.** Write one only when the rule needs type information, logic across several nodes, or an autofix.

Turn on the rules that already exist before you propose a new one.

## Formatting

The formatter owns formatting. Do not add lint rules for spacing, quotes, line length or import layout that the formatter can handle.

## Rules for every check

- **A check fails the gate or it does not exist.** Do not add a warning level. Nobody reads warnings.
- **Every message says what to do instead.** It names a place in the repo that shows the right form. Where adding a suppression is the tempting wrong fix, the message says not to suppress.
- **A real, permanent exception is suppressed at the line.** Write the reason next to the suppression.
- **A suppression baseline only shrinks.** A baseline lists violations that existed before the rule. The gate refuses a slice that adds an entry or raises a count.

## A new rule with existing violations

1. Turn the rule on.
2. Record every existing violation in the baseline.
3. Fix the baseline entries in later work, and remove each entry as you fix it.

Do not leave the rule off until the code is clean. A rule that is off protects nothing.

## Prose-only conventions

A convention that appears only in a README or an agent instruction file is not yet a rule. Treat it as a candidate for the ladder. When your slice touches code the convention governs, check where it sits on the ladder. If it is prose only, say so in the plan and propose the cheapest check that can express it.
