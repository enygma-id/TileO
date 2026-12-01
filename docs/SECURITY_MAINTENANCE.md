# Security maintenance

This guide describes repository controls and the administrator work needed to operate them. It complements the [security reporting policy](../SECURITY.md), [dependency policy](DEPENDENCY_POLICY.md), and [release process](RELEASE_PROCESS.md).

## Automated checks

| Control | Implementation | Evidence and limits |
| --- | --- | --- |
| Dependency updates | [Dependabot configuration](../.github/dependabot.yml) | Weekly proposals for application npm dependencies, independent validators, and GitHub Actions. Updates require review and passing checks. |
| Dependency vulnerability checks | [Security workflow](../.github/workflows/security.yml) | Audits both complete lockfiles, including development dependencies. Either audit failure fails the job; both JSON reports are retained. |
| Static analysis | [CodeQL workflow](../.github/workflows/codeql.yml) | JavaScript/TypeScript and Python with extended security queries on pull requests, pushes to `main`, and a weekly schedule. Findings are published to code scanning after GitHub runs the workflow. |
| Property-based fuzzing | [Security properties](../tests/security-fuzz.test.js) | fast-check exercises JSON preservation, attribute filtering, UTF-8 stream boundaries, feature byte limits, and origin spoofing. Normal `npm test` runs 1,000 cases per property; the security workflow runs 10,000. |
| Action integrity | GitHub workflow `uses` references | Actions are pinned to full commit SHAs. Dependabot proposals must preserve full SHA pins. |
| Signed release provenance | [Protected release workflow](../.github/workflows/release.yml) | After human authorization, GitHub OIDC signs the staged release assets. Verification must succeed before tag/release publication. |

Fuzzing is a development check, separate from the production image's integration tests. Reproduce a reported fast-check seed from the repository root:

```bash
npm ci
npm run build
FC_SEED=12345 FC_NUM_RUNS=10000 node --test tests/security-fuzz.test.js
```

Failure output includes the seed, shrinking path, and counterexample. Preserve that output when investigating a failure. These properties cover specific input boundaries; they do not claim exhaustive parser or application security coverage.

## Dependency remediation

The 2026-11-04 review started from OpenSSF Scorecard's 5.2 snapshot for commit `f81fb466330f038f7649ac37aed942d1dc290a7d`. The independent validator lockfile contained vulnerable Sharp 0.34.5 and minimatch 3.x/5.x. Its overrides now pin Sharp 0.35.5 and minimatch 11.0.4. These address [Sharp's libvips advisory](https://github.com/advisories/GHSA-f88m-g3jw-g9cj), [libheif advisory](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c), [librsvg advisory](https://github.com/advisories/GHSA-wq5f-xc86-pv6w), and [minimatch's denial-of-service advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249). Isolation from the runtime image does not substitute for patching audit tools.

The root lockfile already contained patched fast-uri 3.1.9/4.2.3, Fastify 5.12.7, and fflate 0.8.3. `image-size` was absent from both current lockfiles. Do not interpret an aggregate Scorecard finding as proof that every listed advisory affects the currently installed application. Compare affected version ranges and actual dependency paths, then rerun both audits. A clean audit only reflects the advisories known to its provider at that time.

After remediation on 2026-11-04, both npm audits reported zero vulnerabilities. An OSV batch query covering 434 distinct exact package versions across the two lockfiles returned no affected versions. The 14-result output conformance matrix passed with the updated validator tree, including WMTS with 46 passed, zero failed, and 13 skipped checks. The skipped checks remain visible in the report and are not counted as passes.

The 2026-11-05 follow-up reproduced the seven remaining Scorecard advisories with OSV Scanner 2.5.1, the scanner version used by Scorecard 5.6.0. All seven came from the immutable SPDX SBOM in the [superseded 2026-10-22 archive](history/superseded-baseline-20261022/README.md), which still records fast-uri 3.1.8/4.2.2, Fastify 5.12.5, fflate 0.7.4, and image-size 0.7.5. Both active lockfiles were identical to commit `39e847c644d1e5a19152356121ff2afed3c5da06` and had no OSV findings; fresh npm audits also returned zero vulnerabilities. Directory-local, exact-version overrides now classify these historical packages without changing the archived SBOMs, suppressing license checks, or exempting either active lockfile. A recursive repository scan then returned no findings. A negative control placing the same vulnerable versions in an active lockfile outside the archive still detected all seven advisories. The archive README explains how to reproduce its original findings.

```bash
npm audit
npm audit --prefix tools/output-validation
npm run validators:setup
npm run validate:outputs -- --out-dir artifacts/security-output-conformance
```

Use a fresh output directory for each conformance run. Validator overrides cross upstream version ranges; the full output matrix must pass before accepting an update. Keep these tools outside the production dependency tree and image, as described in [Output Validation](OUTPUT_VALIDATION.md).

Node type declarations must track the supported runtime major in `package.json` (currently Node 24). Dependabot keeps `@types/node` major updates pending a deliberate runtime migration; its minor and patch updates remain enabled. Compiler updates still require typecheck, build, and runtime tests. IPC callbacks must recheck connection state before disconnecting because the channel can close while a send is queued.

Root npm version updates are limited to one open PR because they share a lockfile and a generated notice inventory. Update the PR branch from `main` before producing evidence. When the generated files conflict, resolve the dependency versions in `package.json` and `package-lock.json` first, then regenerate and verify the notice inventory for that lockfile.

Dependabot changes the npm lockfile. TileO also requires committed evidence from the exact npm tarballs. If the notice checks fail on a Dependabot PR, the CI run prepares a `dependency-evidence` artifact when it can verify the new evidence. Download the patch, apply it with `git apply --check dependency-evidence.patch` followed by `git apply dependency-evidence.patch` on the updated PR branch, and review and commit the generated changes. If the patch no longer applies, regenerate the evidence locally. The workflow uses a read-only token and the failing checks rerun after the evidence commit is pushed. A stale inventory can block unrelated workflow-update PRs that inherit the same `main` commit. Formal license-election rows and their tests refer to exact currently locked versions; removed dependencies must not leave placeholder elections.

Root lockfile changes also require the existing upstream notice and license gates:

```bash
node scripts/verify-npm-notices.js --update --changed
node scripts/generate-third-party-notices.js
node scripts/generate-dependency-inventory.js
node scripts/check-notice-parity.js
npm run release:gate
npm test
npm run check:docs
```

The `--changed` option reuses only matching package records whose stored file hashes still match. Omit it to fetch and reverify every locked tarball. Merge one root lockfile update at a time and sync the remaining PR branches with `main` before regenerating their evidence.

## Release signatures

The protected workflow still requires Engineering, Legal-IP, and Release Steward review plus the trusted negative proof. Only its authorized publication path requests signing. The new `TileO-v0.1.0-provenance.sigstore.json` asset is a Sigstore bundle generated by the SHA-pinned `actions/attest` action. It is kept outside the frozen payload and checksum directory so source and license evidence retain their existing validation rules.

[Provenance verification](../scripts/lib/release-attestations.js) invokes GitHub CLI for every payload file and `SHA256SUMS`, enforcing the repository, release workflow, exact source and signer commit, `main` ref, and GitHub-hosted runner. The publication verifier downloads the public bundle anonymously and verifies the public payload again. A signature failure cannot produce `PUBLISHED_VERIFIED`.

Consumers can verify an individual downloaded asset using a current GitHub CLI:

```bash
gh attestation verify TileO-0.1.0-source.tar.gz \
  --bundle TileO-v0.1.0-provenance.sigstore.json \
  --repo enygma-id/TileO \
  --signer-workflow enygma-id/TileO/.github/workflows/release.yml \
  --source-digest <approved-release-commit> \
  --deny-self-hosted-runners
```

See [GitHub's attestation documentation](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations) and the [CLI verification policy](https://cli.github.com/manual/gh_attestation_verify). Adding workflow steps does not retroactively sign the published `v0.1.0` release. This workflow remains version-specific; a subsequent release needs its own versioned evidence and normal protected release preparation. Preserve existing release tags and artifacts.

The published `v0.1.0` notes still describe a candidate with final approvals pending; see [its documented status](RELEASE_PROCESS.md#published-v010-status). Repository security improvements and signed provenance do not grant production authorization or resolve that pending approval state.

## Administrator follow-up

### Scorecard authentication and reruns

The Scorecard workflow accepts a manual dispatch and runs only on `main`. It uses `SCORECARD_TOKEN` when configured and falls back to `GITHUB_TOKEN` when the secret is missing. Each published scan retains both SARIF and JSON results for 14 days in the `scorecard-results` artifact. The pinned Scorecard Action generates the JSON from the same scan when publishing; there is no second scan that could disagree with the SARIF.

To make classic branch protection readable, the repository owner must create a fine-grained PAT limited to `enygma-id/TileO` with **Administration: Read-only** and the automatically granted **Metadata: Read-only**, then store it under **Settings → Secrets and variables → Actions → New repository secret** as `SCORECARD_TOKEN`. The workflow passes it only to the pinned Scorecard Action; signing and publishing continue to use the default GitHub token. Follow the [official authentication guide](https://github.com/ossf/scorecard-action/blob/main/docs/authentication/fine-grained-auth-token.md), set an expiry, and renew the secret before expiry. The token supplies observation access; protection rules must also be configured and verified by an administrator.

The publishing job must contain only the [approved actions](https://github.com/ossf/scorecard-action/blob/fa7117db83c52d787ae5a89f350999701505d78e/README.md#workflow-restrictions); inline `run` steps, including token-presence diagnostics, do not meet that policy. Keep any shell diagnostics in a separate job without `id-token: write`. Confirm publication through the public API's scanned commit and timestamp as well as the workflow artifact; a completed scan alone does not establish that the viewer has accepted the new results.

After merging workflow changes to `main`, an authorized maintainer can run:

```sh
gh workflow run scorecard.yml --repo enygma-id/TileO --ref main
gh run list --repo enygma-id/TileO --workflow scorecard.yml --limit 5
```

On 2026-11-05, rerunning [the existing Scorecard run](https://github.com/enygma-id/TileO/actions/runs/41819281800) cleared the GitHub API 502: CI-Tests scored 10 and the public score became 7.6. That rerun used the unchanged `39e847c` commit, before the archive classification and authentication support described above. It does not certify the result of the new configuration.

### Settings and human assessments

Repository files cannot establish every Scorecard control. After merging, an administrator should:

1. Confirm private vulnerability reporting is enabled under **Settings → Code security**, then test the [private reporting form](https://github.com/enygma-id/TileO/security/advisories/new). Keep its availability consistent with the reporting policy.
2. Confirm code scanning accepts the advanced CodeQL workflow. If default setup is already enabled, choose the intended setup in repository settings rather than running conflicting configurations.
3. Review `main` protection or rulesets: require pull requests, approving reviews, the applicable CI/security checks, and restrict force pushes and deletion. Preserve the existing release environments and reviewer protections.
4. If Scorecard still reports Branch-Protection as inconclusive, inspect its authentication and permissions using the [official fine-grained token guidance](https://github.com/ossf/scorecard-action/blob/main/docs/authentication/fine-grained-auth-token.md). An unreadable protection API is not evidence that protection is absent. Never commit an administrator token or grant broad write access just to make this check readable.
5. Complete a truthful [OpenSSF Best Practices assessment](https://www.bestpractices.dev/) if the project meets the criteria. Registration and human attestations are separate from adding repository files.

At the 2026-11-04 review, the public reporting API returned `enabled: false` and the public branch-rules endpoint returned an empty ruleset list. The latter does not establish the state of classic branch protection; review both settings through an administrator account.

On 2026-11-05, the authenticated account had maintain/push access but no admin access. GitHub marked `main` as protected, but the classic-protection endpoint returned HTTP 404 and the branch-rules endpoint returned an empty list; these responses do not establish the details or sufficiency of the existing protection. No Actions secrets were configured, and Dependabot reported no open alerts. Owner action is still needed to verify protection and add the read-only Scorecard secret. Review the actual successful CI job names when selecting required checks, including `verify`, `Independent output conformance`, `Audit application and independent validators`, the property-based security tests, CodeQL, and release gates. Preserve the release environment protections. Register and complete the OpenSSF Best Practices assessment as an accountable maintainer; repository changes cannot supply that assessment or approvals for a new release candidate.

The Maintained check includes repository age and activity; the Contributors check reflects actual independent participation. These findings require real project history and participation. Do not create artificial activity or claim a badge to alter the score.

After the workflows have run on `main`, inspect the new [Scorecard snapshot](https://scorecard.dev/viewer/?uri=github.com/enygma-id/TileO), including its date and scanned commit. The score may lag the merge. CodeQL execution, hosted signature generation, settings, and a new public score must be verified on GitHub; local checks cannot certify them.
