# Dependency security

Maintainer: SignalSafeSoftware repository owners. Review this baseline monthly and
when workflows, package managers, default branches or publishing methods change.

## Protection baseline

- Dependabot alerts, dependency graph and automatic security updates are enabled.
- `.github/dependabot.yml` schedules version updates for the repository's owned
  manifests and workflows. Keep documented compatibility ignores; a major upgrade
  requires its normal coordinated migration.
- Every pull request runs `Dependency review`: GitHub dependency review (new high/critical vulnerabilities in runtime, development and unknown scopes).
- Every CI run additionally audits every advisory severity for every distinct
  registry package version in the frozen Yarn lock, including development,
  optional, peer and non-host platform packages, using npm 11.21.2. The alias
  projection is an advisory inventory, not a reconstruction of dependency paths
  or production/development classifications. Installed dependency graphs supply
  those paths separately. Audit failures and skipped prerequisites fail the
  existing required `SonarCloud scan` context explicitly.
- The default branch (`main`) uses the `Dependency protection`
  repository ruleset: pull requests, resolved conversations and required checks;
  deletion and force pushes are blocked. No routine bypass is configured.
- Independent review is required where the project's contribution instructions
  require it. The ruleset does not require an unavailable second maintainer's
  approval in this single-maintainer organization.

## Required check contexts

- `Checks (Node 22)`
- `Checks (Node 24)`
- `Dependency review`
- `Packed runtime (Node 19)`
- `Packed runtime (Node 19.0.0)`
- `Packed runtime (Node 20)`
- `Packed runtime (Node 21)`
- `Packed runtime (Node 22)`
- `Packed runtime (Node 23)`
- `Packed runtime (Node 24)`
- `Smoke package (Node 22)`
- `Smoke package (Node 24)`
- `SonarCloud scan`
- `Tests (Node 22)`
- `Tests (Node 24)`

These names match GitHub Actions check contexts. After a workflow/job rename,
update the ruleset in repository Settings → Rules before relying on the new name.
Keep required workflows eligible for every pull request to the protected branch;
workflow-level path filters can otherwise leave required checks pending forever.

## Handling dependency updates

Inspect the release notes and dependency diff. Merge only after the required and
applicable checks pass. Major versions, peer/runtime changes and documented
compatibility exceptions require review and relevant integration verification;
no blanket Dependabot auto-merge is configured. Vulnerability alerts can exist
before a patch is available; enabling protection does not resolve that backlog.
Do not dismiss an alert merely to obtain a passing check.

## npm publishing

Publishing uses the configured GitHub Actions trusted publisher and short-lived
OIDC credentials. A successful tagged OIDC publication was verified during the
November 2026 migration. npm publishing jobs do not read `NPM_TOKEN` or
`NODE_AUTH_TOKEN` secrets. Keep registry-install credentials separate from
publishing and never restore a permanent publish token as a fallback.

## Dependency review — 2026-12-13

The active [Picomatch CVE-2026-138148](https://github.com/advisories/GHSA-xf29-59h2-f9gj)
concerns glob exclusion bypasses with attacker-controlled names. The frozen graph
selects 4.0.7 through development Vitest 5.0.3 and Vite 8.3.8, directly and through
tinyglobby 0.2.17 / fdir 6.5.0. The registry's latest remains 4.0.7; no released fix
is identified. This headless package accepts scenario/device data, not filesystem
or archive names for glob-based access control. Runtime source imports only its
own modules, TreeSpec and Zod. Vitest discovery uses the checked-in
`tests/**/*.test.ts` pattern and trusted repository file names; no HTTP file
server or archive extraction operation is implemented here. A clean normal packed
production consumer excludes Picomatch. These specific reachability facts support
review of this use; development scope alone is insufficient. Re-review when
untrusted file/archive names enter discovery, globs become an access-control
boundary, runtime imports change or a maintained patch becomes available.

The separate [CVE-2026-112366](https://github.com/advisories/GHSA-fc5q-39xc-vjpf)
record is withdrawn as not a security issue. Its review stays separate from the
active record. Provider dispositions require the authorized documented review
process and independent technical review; local advisory results do not establish
private Sonar hotspot, malicious-package or license-risk results. Existing license
policy and historical fixed findings are preserved.
