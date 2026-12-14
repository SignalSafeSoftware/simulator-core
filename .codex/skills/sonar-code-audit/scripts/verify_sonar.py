#!/usr/bin/env python3
"""Fail package CI on incomplete Sonar code, dependency or coverage evidence."""
from __future__ import annotations

import argparse
import datetime
import fnmatch
from decimal import Decimal, InvalidOperation
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from typing import Any

HOST = 'https://sonarcloud.io'
COVERAGE = ('lines_to_cover', 'uncovered_lines', 'conditions_to_cover', 'uncovered_conditions')
METRICS = (*COVERAGE, *('new_' + key for key in COVERAGE), 'coverage', 'new_coverage',
           'security_hotspots', 'security_hotspots_reviewed', 'new_security_hotspots',
           'new_security_hotspots_reviewed', 'security_hotspots_to_review_status',
           'new_security_hotspots_to_review_status', 'sca_count_any_issue', 'new_sca_count_any_issue')


class VerificationError(ValueError):
    """Required evidence is invalid, unavailable or fails the completion policy."""


def number(value: Any, label: str) -> Decimal:
    if not isinstance(value, str):
        raise VerificationError(f'Missing numeric evidence: {label}')
    try:
        parsed = Decimal(value)
    except InvalidOperation as error:
        raise VerificationError(f'Invalid numeric evidence: {label}') from error
    if not parsed.is_finite() or parsed < 0:
        raise VerificationError(f'Invalid numeric evidence: {label}')
    return parsed


def measures_by_key(data: dict[str, Any]) -> dict[str, str]:
    component = data.get('component')
    if not isinstance(component, dict) or not isinstance(component.get('measures'), list):
        raise VerificationError('Missing component measures')
    values: dict[str, str] = {}
    for item in component['measures']:
        if not isinstance(item, dict) or not isinstance(item.get('metric'), str):
            raise VerificationError('Invalid measure record')
        key = item['metric']
        if key in values:
            raise VerificationError(f'Duplicate measure: {key}')
        value = item.get('value')
        if value is None:
            period = item.get('period')
            periods = item.get('periods')
            if isinstance(period, dict):
                value = period.get('value')
            elif isinstance(periods, list) and len(periods) == 1 and isinstance(periods[0], dict):
                value = periods[0].get('value')
        if isinstance(value, str):
            values[key] = value
    return values


def coverage_failures(values: dict[str, str], prefix: str) -> list[str]:
    # Sonar may omit condition metrics for files with no coverable conditions.
    # A line denominator is always required; no-data is never silently 100%.
    lines = number(values.get(prefix + 'lines_to_cover'), prefix + 'lines_to_cover')
    failures = []
    for denominator, uncovered in (('lines_to_cover', 'uncovered_lines'),
                                    ('conditions_to_cover', 'uncovered_conditions')):
        total_key, missed_key = prefix + denominator, prefix + uncovered
        if denominator == 'conditions_to_cover' and total_key not in values and not lines:
            if missed_key in values and number(values[missed_key], missed_key):
                raise VerificationError('Uncovered conditions lack their denominator')
            continue
        total = number(values.get(total_key), total_key)
        missed = number(values.get(missed_key), missed_key)
        if missed > total or total != total.to_integral_value() or missed != missed.to_integral_value():
            raise VerificationError(f'Invalid coverage counters: {total_key}')
        if missed:
            failures.append(f'{missed_key}={missed}')
    percentage = prefix + 'coverage'
    if lines and number(values.get(percentage), percentage) != 100:
        failures.append(f'{percentage} is below 100')
    return failures


def policy_failures(values: dict[str, str], issues: list[dict[str, Any]],
                    conditions: list[dict[str, Any]]) -> list[str]:
    failures = coverage_failures(values, '') + coverage_failures(values, 'new_')
    if issues:
        failures.append(f'{len(issues)} Open/Confirmed/Accepted code issues')
    # SCA can be absent from component measures on some Cloud editions. An
    # explicit actualValue from the same scoped gate is equally valid evidence.
    for key in ('sca_count_any_issue', 'new_sca_count_any_issue'):
        actual = values.get(key)
        if actual is None:
            matches = [c for c in conditions if c.get('metricKey') == key]
            if len(matches) == 1:
                actual = matches[0].get('actualValue')
        if number(actual, key):
            failures.append(f'{key} is nonzero')
    for prefix in ('', 'new_'):
        key = prefix + 'security_hotspots'
        count = number(values.get(key), key)
        if count != count.to_integral_value():
            raise VerificationError('Invalid hotspot count')
        if count:
            outstanding = number(values.get(prefix + 'security_hotspots_to_review_status'), prefix + 'security_hotspots_to_review_status')
            if outstanding or number(values.get(prefix + 'security_hotspots_reviewed'), prefix + 'security_hotspots_reviewed') != 100:
                failures.append(prefix + 'security hotspots are not fully reviewed')
    return failures


class Client:
    def __init__(self, token: str) -> None:
        self.token = token

    def read(self, endpoint: str, query: dict[str, str]) -> dict[str, Any]:
        request = urllib.request.Request(
            HOST + '/api/' + endpoint + '?' + urllib.parse.urlencode(query),
            headers={'Authorization': 'Bearer ' + self.token},
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                data = json.load(response)
        except urllib.error.HTTPError as error:
            raise VerificationError(f'{endpoint}: HTTP {error.code}; evidence unknown') from None
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
            raise VerificationError(f'{endpoint}: evidence unavailable or invalid') from None
        if not isinstance(data, dict):
            raise VerificationError(f'{endpoint}: expected an object')
        return data

    def pages(self, endpoint: str, field: str, query: dict[str, str]) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        seen: set[str] = set()
        total = None
        for page in range(1, 101):
            data = self.read(endpoint, {**({'organization': 'signalsafesoftware'} if endpoint == 'issues/search' else {}), **query, 'ps': '500', 'p': str(page)})
            batch, paging = data.get(field), data.get('paging')
            if not isinstance(batch, list) or not all(isinstance(item, dict) for item in batch):
                raise VerificationError('Invalid inventory page')
            current_total = paging.get('total') if isinstance(paging, dict) else data.get('total')
            if type(current_total) is not int or current_total < 0 or (total is not None and total != current_total):
                raise VerificationError('Missing or unstable inventory total')
            total = current_total
            for item in batch:
                key = item.get('key')
                if not isinstance(key, str) or key in seen:
                    raise VerificationError('Duplicate or missing inventory identity')
                seen.add(key)
            items.extend(batch)
            if len(items) == total:
                return items
            if not batch or len(items) > total:
                raise VerificationError('Incomplete inventory pagination')
        raise VerificationError('Inventory exceeds supported pagination; review required')


def repository_path(root: Path, value: str) -> str:
    path = Path(value)
    resolved = path.resolve() if path.is_absolute() else (root / path).resolve()
    try:
        return resolved.relative_to(root.resolve()).as_posix()
    except ValueError:
        raise VerificationError('Coverage path is outside the checkout') from None


def lcov_files(path: Path, root: Path) -> dict[str, int]:
    files: dict[str, int] = {}
    current = None
    for line in path.read_text().splitlines():
        if line.startswith('SF:'):
            current = repository_path(root, line[3:])
            files.setdefault(current, 0)
        elif line.startswith(('DA:', 'BRDA:', 'FNDA:')):
            if current is None:
                raise VerificationError('LCOV counters precede the source identity')
            files[current] += 1
            values = line.split(':', 1)[1].split(',')
            value = values[1] if line.startswith('DA:') else values[0] if line.startswith('FNDA:') else values[-1]
            if value == '-' or number(value, 'LCOV execution count') == 0:
                raise VerificationError('Native LCOV contains an uncovered line, function or condition')
    if not files:
        raise VerificationError('LCOV report contains no source records')
    return files


def cobertura_files(path: Path, root: Path) -> dict[str, int]:
    tree = ET.parse(path)
    files: dict[str, int] = {}
    for item in tree.findall('.//class'):
        filename = item.get('filename')
        if not filename:
            raise VerificationError('Cobertura class has no filename')
        candidates = [filename] + [str(Path(source.text) / filename) for source in tree.findall('.//sources/source') if source.text]
        matches = {repository_path(root, name) for name in candidates if (root / name).is_file()}
        if len(matches) != 1:
            raise VerificationError('Cobertura source path is absent or ambiguous')
        files[next(iter(matches))] = len(item.findall('./lines/line'))
        for line in item.findall('./lines/line'):
            if number(line.get('hits'), 'Cobertura line hits') == 0:
                raise VerificationError('Native Cobertura contains uncovered lines')
            if line.get('branch') == 'true':
                match = re.fullmatch(r'[0-9.]+% \((\d+)/(\d+)\)', line.get('condition-coverage', ''))
                if not match or match[1] != match[2]:
                    raise VerificationError('Native Cobertura contains uncovered or unknown conditions')
    if not files:
        raise VerificationError('Cobertura report contains no source records')
    return files


def is_test_or_declaration(path: str) -> bool:
    name = Path(path).name
    return (any(part in {'tests', 'test', '__tests__'} for part in Path(path).parts)
            or name.startswith('test_') or name.endswith(('_test.py', '.d.ts', '.d.mts', '.d.cts'))
            or '.test.' in name or '.spec.' in name)


def coverage_inventory(root: Path, policy_path: Path) -> dict[str, Any]:
    policy = json.loads(policy_path.read_text())
    if not isinstance(policy, dict) or not isinstance(policy.get('reports'), list) or not policy['reports']:
        raise VerificationError('Coverage policy must name the real native reports')
    exceptions = policy.get('nonExecutable', {})
    harnesses = policy.get('testHarnesses', {})
    if not isinstance(exceptions, dict) or not all(isinstance(key, str) and isinstance(value, str) and len(value.strip()) >= 20 for key, value in exceptions.items()):
        raise VerificationError('Non-eligible files require exact paths and substantive reasons')
    if not isinstance(harnesses, dict) or not all(isinstance(key, str) and isinstance(value, str) and len(value.strip()) >= 20 for key, value in harnesses.items()):
        raise VerificationError('Test harnesses require exact paths and substantive ownership reasons')
    tracked = subprocess.check_output(['git', '-C', str(root), 'ls-files', '-z'], text=True).split('\0')
    executable = {name for name in tracked if name and Path(name).suffix in {'.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.py'}
                  and not is_test_or_declaration(name)
                  and (not name.startswith('.codex/') or name.startswith('.codex/skills/sonar-code-audit/scripts/'))}
    if not (set(exceptions) | set(harnesses)) <= executable or set(exceptions) & set(harnesses):
        raise VerificationError('Coverage exceptions contain stale or non-executable paths')
    eligible = executable - set(exceptions) - set(harnesses)
    reported: dict[str, int] = {}
    for report in policy['reports']:
        if not isinstance(report, str):
            raise VerificationError('Invalid coverage report path')
        path = root / repository_path(root, report)
        reported.update(cobertura_files(path, root) if path.suffix == '.xml' else lcov_files(path, root))
    missing = sorted(eligible - set(reported))
    if missing:
        raise VerificationError('Eligible tracked files absent from native coverage: ' + ', '.join(missing))
    empty = sorted(name for name in eligible if not reported[name])
    if empty:
        raise VerificationError('Eligible executable files have empty native coverage records: ' + ', '.join(empty))
    properties = {}
    for line in (root / 'sonar-project.properties').read_text().splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            properties[key.strip()] = [part.strip() for part in value.split(',') if part.strip()]
    sources = properties.get('sonar.sources', [])
    excluded = properties.get('sonar.exclusions', []) + properties.get('sonar.coverage.exclusions', []) + properties.get('sonar.test.inclusions', [])
    tests = properties.get('sonar.tests', [])
    test_inclusions = properties.get('sonar.test.inclusions', [])
    test_exclusions = properties.get('sonar.test.exclusions', [])

    def within(name: str, roots: list[str]) -> bool:
        return any(root == '.' or name == root or name.startswith(root.rstrip('/') + '/') for root in roots)

    def classified_test(name: str) -> bool:
        return (within(name, tests)
                and (not test_inclusions or any(fnmatch.fnmatchcase(name, pattern) for pattern in test_inclusions))
                and not any(fnmatch.fnmatchcase(name, pattern) for pattern in test_exclusions))

    for name in harnesses:
        if not classified_test(name):
            raise VerificationError('Declared test harness is not classified as a Sonar test input')
    omitted = [name for name in sorted(eligible) if not within(name, sources)
               or any(fnmatch.fnmatchcase(name, pattern) for pattern in excluded)
               or classified_test(name)]
    if omitted:
        raise VerificationError('Eligible files omitted from Sonar source/coverage ownership: ' + ', '.join(omitted))
    return {'eligibleFiles': sorted(eligible), 'reportedFiles': sorted(reported), 'nonExecutable': exceptions, 'testHarnesses': harnesses, 'reports': policy['reports']}


def report_task(path: Path, project: str, scope: dict[str, str], default_branch: str | None = None) -> dict[str, str]:
    fields = dict(line.split('=', 1) for line in path.read_text().splitlines() if '=' in line)
    if fields.get('serverUrl', '').rstrip('/') != HOST or fields.get('projectKey') != project:
        raise VerificationError('Scanner task server/project mismatch')
    task = fields.get('ceTaskId', '')
    if not re.fullmatch(r'[A-Za-z0-9_-]+', task):
        raise VerificationError('Missing scanner task identity')
    url = urllib.parse.urlparse(fields.get('dashboardUrl', ''))
    query = urllib.parse.parse_qs(url.query)
    if url.scheme != 'https' or url.netloc != 'sonarcloud.io' or query.get('id') != [project]:
        raise VerificationError('Scanner dashboard scope mismatch')
    for key, value in scope.items():
        if query.get(key) != [value]:
            if key == 'branch' and value == default_branch and 'branch' not in query and 'pullRequest' not in query:
                continue  # collect() independently verifies isMain and the actual commit.
            raise VerificationError('Scanner branch/pull-request scope mismatch')
    return fields


def revision_evidence(client: Client, project: str, scope: dict[str, str], revision: str) -> dict[str, Any]:
    is_pr = 'pullRequest' in scope
    endpoint = 'project_pull_requests/list' if is_pr else 'project_branches/list'
    data = client.read(endpoint, {'project': project})
    rows = data.get('pullRequests' if is_pr else 'branches')
    field, value = ('key', scope['pullRequest']) if is_pr else ('name', scope['branch'])
    matches = [row for row in rows if isinstance(row, dict) and row.get(field) == value] if isinstance(rows, list) else []
    if len(matches) != 1 or not isinstance(matches[0].get('commit'), dict) or matches[0]['commit'].get('sha') != revision:
        raise VerificationError('Provider branch/PR revision differs from analyzed checkout')
    if not isinstance(matches[0].get('analysisDate'), str) or not matches[0]['analysisDate']:
        raise VerificationError('Provider analysis timestamp is unavailable')
    return matches[0]


def collect(client: Client, project: str, scope: dict[str, str], task_id: str,
            revision: str, default_branch: str | None = None) -> dict[str, Any]:
    before = revision_evidence(client, project, scope, revision)
    if scope.get('branch') == default_branch and before.get('isMain') is not True:
        raise VerificationError('Git default branch is not the Sonar main branch')
    task = client.read('ce/task', {'id': task_id}).get('task')
    if not isinstance(task, dict) or task.get('status') != 'SUCCESS' or task.get('componentKey') != project:
        raise VerificationError('Scanner task is not a successful analysis for this project')
    analysis = task.get('analysisId')
    if not isinstance(analysis, str) or not analysis:
        raise VerificationError('Scanner task lacks analysis identity')
    gate = client.read('qualitygates/project_status', {'analysisId': analysis}).get('projectStatus')
    if not isinstance(gate, dict) or not isinstance(gate.get('conditions'), list):
        raise VerificationError('Missing exact-analysis gate evidence')
    issues = client.pages('issues/search', 'issues', {'componentKeys': project,
                         'issueStatuses': 'OPEN,CONFIRMED,ACCEPTED', **scope})
    measures = client.read('measures/component', {'component': project,
                           'metricKeys': ','.join(METRICS), **scope})
    values = measures_by_key(measures)
    failures = policy_failures(values, issues, gate['conditions'])
    if gate.get('status') != 'OK':
        failures.append('Exact-analysis quality gate is not OK')
    after = revision_evidence(client, project, scope, revision)
    if before != after:
        raise VerificationError('Analysis scope changed during inventory collection; retry the scan')
    return {'project': project, 'scope': scope, 'revision': revision,
            'analysisId': analysis, 'taskId': task_id, 'task': task,
            'qualityGate': gate, 'measures': values, 'issues': issues,
            'revisionEvidence': after, 'failures': failures,
            'inventoryEvidence': {'code': 'paginated active statuses including Accepted',
                                  'hotspots': 'explicit count and review measures',
                                  'dependencies': 'explicit overall/new all-risk counts; nonzero requires dedicated risk review'},
            'queriedAt': datetime.datetime.now(datetime.timezone.utc).isoformat()}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', required=True)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument('--branch')
    selection.add_argument('--pull-request')
    parser.add_argument('--revision', required=True)
    parser.add_argument('--default-branch', required=True)
    parser.add_argument('--coverage-policy', type=Path, default=Path('sonar-coverage.json'))
    parser.add_argument('--task-file', type=Path, default=Path('.scannerwork/report-task.txt'))
    parser.add_argument('--output', type=Path, default=Path('sonar-verification.json'))
    args = parser.parse_args()
    try:
        if not re.fullmatch(r'[0-9a-f]{40}', args.revision):
            raise VerificationError('Expected a full Git revision')
        actual = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
        if actual != args.revision:
            raise VerificationError('Verification revision differs from checkout; pass that revision to the scanner too')
        inventory = coverage_inventory(Path.cwd(), args.coverage_policy)
        token = os.environ.get('SONAR_TOKEN')
        if not token:
            raise VerificationError('SONAR_TOKEN is unavailable; analysis evidence is unknown')
        scope = {'pullRequest': args.pull_request} if args.pull_request else {'branch': args.branch}
        task = report_task(args.task_file, args.project, scope, args.default_branch)
        result = collect(Client(token), args.project, scope, task['ceTaskId'], args.revision, args.default_branch)
        result['coverageInventory'] = inventory
    except (VerificationError, OSError, json.JSONDecodeError, ET.ParseError) as error:
        # Only controlled exception text is reported. Never serialize request headers,
        # tokens, server bodies or uncontrolled network/OS error messages.
        message = str(error) if isinstance(error, VerificationError) else type(error).__name__
        result = {'project': args.project, 'revision': args.revision,
                  'failures': [message], 'state': 'unknown-or-invalid'}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({key: result.get(key) for key in ('project', 'scope', 'revision', 'analysisId', 'failures')}, indent=2))
    return int(bool(result['failures']))


if __name__ == '__main__':
    sys.exit(main())
