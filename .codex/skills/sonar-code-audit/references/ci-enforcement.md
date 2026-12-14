# Package CI integration

Run the package's normal full-scope coverage commands and artifact/runtime/peer checks. `sonar-coverage.json` names the real LCOV/Cobertura files and exact genuinely non-executable/generated exceptions or genuinely test-only harness ownership with substantive ownership reasons. The guard enumerates tracked authored executable JS/TS/Python, including scripts/config/examples and this shared checker, and fails missing or empty eligible records, uncovered native lines/conditions/functions, and Sonar source omissions/reclassification. Declaration-only/test inputs are not package executable-source coverage. Existing upstream skills outside this policy are separate owners; do not count their mirrored assets as package implementation.

Example policy (adapt report paths; do not invent exceptions):

```json
{"reports": ["coverage/lcov.info", "coverage/sonar-policy.xml"], "nonExecutable": {}}
```

Run the shared checker suite with branch coverage, requiring 100%, before the Sonar scan. Use isolated tooling and the supplied hash-pinned `requirements.txt`:

```sh
python3 -m venv "$RUNNER_TEMP/sonar-policy"
"$RUNNER_TEMP/sonar-policy/bin/python" -m pip install --require-hashes -r .codex/skills/sonar-code-audit/requirements.txt
"$RUNNER_TEMP/sonar-policy/bin/python" -m coverage run --rcfile=/dev/null --branch --source=.codex/skills/sonar-code-audit/scripts --omit='*/test_verify_sonar.py' -m unittest discover -s .codex/skills/sonar-code-audit/scripts -p test_verify_sonar.py
"$RUNNER_TEMP/sonar-policy/bin/python" -m coverage report --rcfile=/dev/null --fail-under=100
"$RUNNER_TEMP/sonar-policy/bin/python" -m coverage xml --rcfile=/dev/null -o coverage/sonar-policy.xml
```

Give coverage its own `COVERAGE_FILE` (e.g. `$RUNNER_TEMP/sonar-policy.coverage`) so it cannot overwrite package Python coverage. Include `.codex/skills/sonar-code-audit/scripts/verify_sonar.py` in `sonar.sources` and the checker test in `sonar.tests`; append the new XML to existing `sonar.python.coverage.reportPaths`. Preserve all existing owned-language imports and source roots. Do not classify executable package helpers as tests to bypass coverage.

Pass the actual checkout revision explicitly to `sonar.scm.revision`. After that scan completes, invoke the shared verifier in the same required CI job:

```sh
python3 .codex/skills/sonar-code-audit/scripts/verify_sonar.py --project PROJECT_KEY --branch "$BRANCH" --default-branch "$DEFAULT_BRANCH" --revision "$(git rev-parse HEAD)"
```

For a PR replace `--branch` with `--pull-request "$PR_NUMBER"`; get the default branch from the trusted GitHub repository event metadata. Keep tokens in environment secrets. Upload `sonar-verification.json` and coverage reports even on failure. No missing token, skipped scan, fork eligibility guard or unknown provider result may turn the package's required completion check green. Do not create a privileged workflow to execute untrusted fork code.

The verifier reads the scanner task/exact analysis gate, before/after provider revision metadata, all active code pages including Accepted, raw coverage counters, explicit hotspot review status and overall/new SCA counts. Nonzero risk counts require the separate detailed advisory inventory and remediation. An unavailable metric/inventory fails; never replace it with a passing badge or assumed zero. Final qualification includes the actual merged Git default revision and fresh provider main analysis.
