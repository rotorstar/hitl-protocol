# Contributing to HITL Protocol

Thank you for your interest in contributing to the HITL Protocol specification. This document provides guidelines for contributing.

## How to Contribute

### Reporting Issues

- **Spec ambiguity** — If the specification is unclear or contradictory, [open an issue](https://github.com/rotorstar/hitl-protocol/issues/new?template=bug-report.md) describing the ambiguity and your interpretation.
- **Spec change proposal** — If you want to propose a change to the specification, [open an issue](https://github.com/rotorstar/hitl-protocol/issues/new?template=spec-change.md) first to discuss the change before submitting a PR.
- **Implementation report** — If you've built an implementation, [let us know](https://github.com/rotorstar/hitl-protocol/issues/new?template=implementation-report.md) so we can list it.

### Pull Requests

1. **Fork** the repository
2. **Create a branch** from `main` with a descriptive name (e.g., `spec/clarify-poll-retry`, `examples/add-cicd-approval`)
3. **Make your changes**
4. **Submit a PR** with a clear description of what changed and why

### What We Accept

| Contribution Type | Process |
|-------------------|---------|
| Typo / grammar fixes | Direct PR |
| Clarification of existing spec text | Direct PR |
| New examples | Direct PR |
| New implementation listing | Direct PR |
| Schema corrections | Issue first, then PR |
| New spec section | Issue + discussion first |
| Breaking change (review types, field names, status codes) | Issue + RFC process |

## Specification Change Process

Changes to the normative specification follow this process. Before version 1.0, breaking changes are released as a new minor draft.

### Minor Changes (patch version)
- Clarifications, typo fixes, better examples
- No behavioral change for implementations
- Reviewed by one maintainer

### Additive Changes (minor version)
- New optional fields, new optional transport mechanisms
- Backwards-compatible — existing implementations continue to work
- Issue discussion required, reviewed by two maintainers

### Breaking Changes (major version)
- Changes to required fields, status codes, review types
- Existing implementations may need updates
- RFC process: Issue → Discussion (30 days) → PR → Review by all maintainers

## RFC Process for Breaking Changes

1. **Open an issue** with the `rfc` label describing the proposed change
2. **Include**: motivation, proposed change, migration path, impact assessment
3. **Discussion period**: minimum 30 days for community feedback
4. **Decision**: maintainers evaluate feedback and accept/reject/modify
5. **Implementation**: if accepted, PR with spec change + migration guide

## Writing Style

The specification uses [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119) key words (MUST, SHOULD, MAY, etc.). When contributing spec text:

- Use present tense
- Be precise — avoid ambiguous wording
- Include examples for new concepts
- Distinguish normative ("MUST") from informational text
- Keep field descriptions concise — one sentence preferred

## JSON Schema Changes

When modifying JSON schemas in `schemas/`:

- Validate against [JSON Schema Draft 2020-12](https://json-schema.org/draft/2020-12/schema)
- Ensure `$id` URLs are consistent
- Add `description` fields to all new properties
- Test with at least two JSON Schema validators

## Examples

When adding examples in `examples/`:

- Use realistic data (not `foo`/`bar`)
- Cover the complete flow: request, answer 202, poll, result
- Name files with a numbered prefix and a descriptive name

`pnpm --filter hitl-tests-node test` validates every example and every JSON block in the guides.

## Development

You need Node.js 24 or newer and pnpm 12 or newer.

```bash
pnpm install
pnpm run build
pnpm run typecheck
pnpm run test
```

[tests/README.md](tests/README.md) lists all suites, including the ones for Python and the browser.

## Website

The [website](https://rotorstar.github.io/hitl-protocol/) is built by GitHub Pages from the Markdown files in this repository. Every file in `docs/` starts with `type`, `title` and `description`, so people, search engines and agents can find it. Link to files, not to folders: write `examples/README.md` instead of `examples/`.

With Docker you can build it exactly as GitHub Pages does and then check links, titles and descriptions:

```bash
docker run --rm --platform linux/amd64 -v "$PWD":/github/workspace \
  -e GITHUB_WORKSPACE=/github/workspace -e GITHUB_REPOSITORY=rotorstar/hitl-protocol \
  -e INPUT_SOURCE=. -e INPUT_DESTINATION=_site ghcr.io/actions/jekyll-build-pages:v1.0.13
node scripts/check-site.mjs _site
```

## Code of Conduct

- Be respectful and constructive
- Focus on the technical merits of proposals
- Acknowledge that different agent ecosystems have different needs
- We aim for a protocol that works for the broadest set of agent architectures

## License

By contributing, you agree that your contributions will be licensed under the Apache License 2.0.

## Questions?

[Open an issue](https://github.com/rotorstar/hitl-protocol/issues/new).
