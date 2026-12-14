"""Exercise completion decisions against incomplete and contradictory evidence."""
from __future__ import annotations
import contextlib
import io
import json
import os
import runpy
import subprocess
import sys
import tempfile
import urllib.error
import unittest
from pathlib import Path
from unittest.mock import patch
import verify_sonar as verifier


def complete() -> dict[str, str]:
    values = {}
    for prefix in ('', 'new_'):
        values.update({prefix+'lines_to_cover':'12', prefix+'uncovered_lines':'0',
                       prefix+'conditions_to_cover':'6', prefix+'uncovered_conditions':'0',
                       prefix+'coverage':'100.0', prefix+'security_hotspots':'0',
                       prefix+'sca_count_any_issue':'0', prefix+'security_hotspots_to_review_status':'0'})
    return values


class Decisions(unittest.TestCase):
    def test_complete_evidence_passes(self):
        self.assertEqual(verifier.policy_failures(complete(), [], []), [])

    def test_rounded_badge_cannot_hide_uncovered_lines_or_conditions(self):
        for metric in ('uncovered_lines','uncovered_conditions','new_uncovered_lines','new_uncovered_conditions'):
            with self.subTest(metric=metric):
                values=complete(); values[metric]='1'
                self.assertTrue(verifier.policy_failures(values, [], []))

    def test_missing_coverage_or_risk_inventory_is_unknown(self):
        for metric in ('lines_to_cover','uncovered_lines','conditions_to_cover','uncovered_conditions',
                       'new_lines_to_cover','coverage','sca_count_any_issue','new_sca_count_any_issue','security_hotspots'):
            with self.subTest(metric=metric):
                values=complete(); del values[metric]
                with self.assertRaises(verifier.VerificationError):
                    verifier.policy_failures(values, [], [])

    def test_zero_new_lines_is_not_applicable(self):
        values=complete()
        for key in ('lines_to_cover','uncovered_lines'):
            values['new_'+key]='0'
        for key in ('new_coverage','new_conditions_to_cover','new_uncovered_conditions'):
            del values[key]
        self.assertEqual(verifier.policy_failures(values, [], []), [])

    def test_any_active_or_accepted_code_issue_fails(self):
        for status in ('OPEN','CONFIRMED','ACCEPTED'):
            with self.subTest(status=status):
                self.assertTrue(verifier.policy_failures(complete(), [{'key':'one','issueStatus':status}], []))

    def test_each_dependency_scope_and_hotspot_review_are_enforced(self):
        for key in ('sca_count_any_issue','new_sca_count_any_issue'):
            values=complete(); values[key]='1'
            self.assertTrue(verifier.policy_failures(values, [], []))
        for prefix in ('', 'new_'):
            values=complete(); values[prefix+'security_hotspots']='1'
            with self.assertRaises(verifier.VerificationError):
                verifier.policy_failures(values, [], [])
            values[prefix+'security_hotspots_reviewed']='99.9'
            self.assertTrue(verifier.policy_failures(values, [], []))
            values[prefix+'security_hotspots_reviewed']='100'
            self.assertEqual(verifier.policy_failures(values, [], []), [])

    def test_only_explicit_gate_sca_values_can_replace_missing_measures(self):
        values=complete(); del values['sca_count_any_issue']
        condition={'metricKey':'sca_count_any_issue','actualValue':'0'}
        self.assertEqual(verifier.policy_failures(values, [], [condition]), [])
        with self.assertRaises(verifier.VerificationError):
            verifier.policy_failures(values, [], [{'metricKey':'sca_count_any_issue','status':'OK'}])

    def test_invalid_numeric_counters_fail(self):
        for value in ('NaN','Infinity','-1','garbage',False,None):
            with self.subTest(value=value), self.assertRaises(verifier.VerificationError):
                verifier.number(value,'example')
        for value in ('0.5','99'):
            values=complete(); values['uncovered_lines']=value
            with self.assertRaises(verifier.VerificationError):
                verifier.policy_failures(values, [], [])

    def test_modern_and_period_measure_shapes(self):
        rows=[{'metric':'coverage','value':'100'}, {'metric':'new_coverage','period':{'value':'100'}},
              {'metric':'new_lines_to_cover','periods':[{'index':1,'value':'12'}]}]
        self.assertEqual(verifier.measures_by_key({'component':{'measures':rows}}),
                         {'coverage':'100','new_coverage':'100','new_lines_to_cover':'12'})
        with self.assertRaises(verifier.VerificationError):
            verifier.measures_by_key({'component':{'measures':rows+rows}})

    def test_scanner_report_identity_and_scope(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'report-task.txt'
            path.write_text('serverUrl=https://sonarcloud.io\nprojectKey=example\nceTaskId=task-1\ndashboardUrl=https://sonarcloud.io/dashboard?id=example&pullRequest=42\n')
            self.assertEqual(verifier.report_task(path,'example',{'pullRequest':'42'})['ceTaskId'],'task-1')
            for project,scope in [('wrong',{'pullRequest':'42'}),('example',{'pullRequest':'43'}),('example',{'branch':'main'})]:
                with self.assertRaises(verifier.VerificationError):
                    verifier.report_task(path,project,scope)

    def test_paginated_inventory_does_not_ignore_second_page(self):
        client=verifier.Client('test-only-token')
        pages=[{'issues':[{'key':'a'}],'paging':{'total':2}},
               {'issues':[{'key':'b','issueStatus':'ACCEPTED'}],'paging':{'total':2}}]
        with patch.object(client,'read',side_effect=pages):
            self.assertEqual([r['key'] for r in client.pages('issues/search','issues',{})],['a','b'])

    def test_incomplete_unstable_or_duplicate_pages_fail(self):
        for pages in ([{'issues':[],'paging':{'total':1}}],
                      [{'issues':[],'paging':{}}],
                      [{'issues':[{'key':'a'}],'paging':{'total':2}}, {'issues':[{'key':'a'}],'paging':{'total':2}}],
                      [{'issues':[{'key':'a'}],'paging':{'total':2}}, {'issues':[{'key':'b'}],'paging':{'total':3}}]):
            client=verifier.Client('test-only-token')
            with self.subTest(pages=pages), patch.object(client,'read',side_effect=pages), self.assertRaises(verifier.VerificationError):
                client.pages('issues/search','issues',{})





class EvidenceValidation(unittest.TestCase):
    def test_measure_shapes_reject_invalid_objects_and_ignore_unavailable_values(self):
        for data in ({}, {'component': []}, {'component': {'measures': None}},
                     {'component': {'measures': [None]}}, {'component': {'measures': [{'metric': 3}]}}):
            with self.subTest(data=data), self.assertRaises(verifier.VerificationError):
                verifier.measures_by_key(data)
        self.assertEqual(verifier.measures_by_key({'component': {'measures': [
            {'metric': 'missing'}, {'metric': 'malformed', 'periods': [{}, {}]},
            {'metric': 'number', 'value': 100}, {'metric': 'null-period', 'period': {}}
        ]}}), {})

    def test_coverage_denominators_and_exact_review_counts(self):
        values = complete()
        values['new_lines_to_cover'] = values['new_uncovered_lines'] = '0'
        del values['new_conditions_to_cover']
        values['new_uncovered_conditions'] = '1'
        with self.assertRaisesRegex(verifier.VerificationError, 'lack their denominator'):
            verifier.policy_failures(values, [], [])
        for prefix in ('', 'new_'):
            for key, value in (('coverage', '99.9'), ('security_hotspots', '1.5')):
                values = complete(); values[prefix + key] = value
                if key == 'coverage':
                    self.assertIn(prefix + 'coverage is below 100', verifier.policy_failures(values, [], []))
                else:
                    with self.assertRaisesRegex(verifier.VerificationError, 'hotspot count'):
                        verifier.policy_failures(values, [], [])
            values = complete()
            values.update({prefix+'security_hotspots': '20001', prefix+'security_hotspots_reviewed': '100',
                           prefix+'security_hotspots_to_review_status': '1'})
            self.assertTrue(verifier.policy_failures(values, [], []), 'A rounded 100% cannot hide an outstanding hotspot')
        values = complete(); del values['sca_count_any_issue']
        with self.assertRaises(verifier.VerificationError):
            verifier.policy_failures(values, [], [{'metricKey': 'sca_count_any_issue', 'actualValue': '0'}] * 2)

    def test_client_uses_only_the_configured_destination_and_parses_objects(self):
        client = verifier.Client('unit-test-only-credential')
        with patch('urllib.request.urlopen', return_value=io.BytesIO(b'{"valid":true}')) as opening:
            self.assertEqual(client.read('issues/search', {'project': 'a/b'}), {'valid': True})
        request = opening.call_args.args[0]
        self.assertEqual(request.full_url, 'https://sonarcloud.io/api/issues/search?project=a%2Fb')
        self.assertEqual(request.get_header('Authorization'), 'Bearer unit-test-only-credential')
        self.assertEqual(opening.call_args.kwargs['timeout'], 30)
        with patch('urllib.request.urlopen', return_value=io.BytesIO(b'[]')):
            with self.assertRaisesRegex(verifier.VerificationError, 'expected an object'):
                client.read('issues/search', {})

    def test_network_failures_and_response_bodies_cannot_disclose_credentials(self):
        client = verifier.Client('unit-test-only-credential')
        failures = [urllib.error.HTTPError('https://sonarcloud.io/api/a', 403, 'unit-test-only-credential', {}, io.BytesIO(b'private server body')),
                    urllib.error.URLError('unit-test-only-credential'), TimeoutError('unit-test-only-credential')]
        for failure in failures:
            with self.subTest(kind=type(failure).__name__), patch('urllib.request.urlopen', side_effect=failure):
                with self.assertRaises(verifier.VerificationError) as caught:
                    client.read('issues/search', {})
                self.assertNotIn('unit-test-only-credential', str(caught.exception))
                self.assertNotIn('private server body', str(caught.exception))
        with patch('urllib.request.urlopen', return_value=io.BytesIO(b'not JSON')):
            with self.assertRaisesRegex(verifier.VerificationError, 'unavailable or invalid'):
                client.read('issues/search', {})

    def test_inventory_validation_and_bounded_pagination(self):
        invalid = [
            {'issues': None, 'paging': {'total': 0}},
            {'issues': [None], 'paging': {'total': 1}},
            {'issues': [], 'paging': {'total': -1}},
            {'issues': [], 'paging': {'total': True}},
            {'issues': [{}], 'paging': {'total': 1}},
            {'issues': [{'key': 1}], 'paging': {'total': 1}},
            {'issues': [{'key': 'a'}], 'paging': {'total': 0}},
        ]
        client = verifier.Client('unit-test')
        for response in invalid:
            with self.subTest(response=response), patch.object(client, 'read', return_value=response), self.assertRaises(verifier.VerificationError):
                client.pages('issues/search', 'issues', {})
        with patch.object(client, 'read', return_value={'issues': [], 'total': 0}):
            self.assertEqual(client.pages('issues/search', 'issues', {}), [])
        responses = [{'issues': [{'key': str(page)}], 'paging': {'total': 101}} for page in range(100)]
        with patch.object(client, 'read', side_effect=responses), self.assertRaisesRegex(verifier.VerificationError, 'exceeds supported pagination'):
            client.pages('issues/search', 'issues', {})


class RepositoryFixture(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.policy = self.root / 'sonar-coverage.json'
        self.write('src/main.ts', 'export const value = 1;\n')
        self.write('scripts/helper.py', 'value = 1\n')
        self.write('.codex/skills/sonar-code-audit/scripts/verify_sonar.py', 'value = 1\n')
        self.write('.codex/other/helpers.py', 'unrelated_skill = 1\n')
        self.write('src/contracts.d.ts', 'declare const value: number;\n')
        self.write('tests/main.test.ts', 'test("owned test", () => {});\n')
        self.write('README.md', 'Fixture repository\n')
        self.write('coverage/lcov.info', 'TN:owning suite\nSF:src/main.ts\nDA:1,1\nBRDA:1,0,0,1\nFNDA:1,work\nend_of_record\n')
        self.write('coverage/shared.xml', self.xml())
        self.write('sonar-project.properties', '# executable ownership\nsonar.sources=src,scripts,.codex/skills/sonar-code-audit/scripts\nsonar.tests=tests\nsonar.test.inclusions=tests/**\nsonar.python.coverage.reportPaths=coverage/shared.xml\n')
        self.write_policy({'reports': ['coverage/lcov.info', 'coverage/shared.xml']})
        subprocess.run(['git', 'init', '-q', str(self.root)], check=True, capture_output=True)
        subprocess.run(['git', '-C', str(self.root), 'add', '.'], check=True, capture_output=True)
        subprocess.run(['git', '-C', str(self.root), '-c', 'user.name=Test Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'local fixture'], check=True, capture_output=True)
        self.revision = subprocess.check_output(['git', '-C', str(self.root), 'rev-parse', 'HEAD'], text=True).strip()

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        return path

    def write_policy(self, policy):
        self.policy.write_text(json.dumps(policy))

    def xml(self, filename='scripts/helper.py', line='<line number="1" hits="1" branch="true" condition-coverage="100% (2/2)"/>'):
        return '<coverage><sources><source>.</source><source/></sources><packages><package><classes><class filename="' + filename + '"><lines>' + line + '</lines></class><class filename=".codex/skills/sonar-code-audit/scripts/verify_sonar.py"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>'



class NativeReports(RepositoryFixture):
    def test_relative_absolute_and_outside_paths(self):
        self.assertEqual(verifier.repository_path(self.root, 'src/main.ts'), 'src/main.ts')
        self.assertEqual(verifier.repository_path(self.root, str(self.root / 'src/main.ts')), 'src/main.ts')
        with self.assertRaisesRegex(verifier.VerificationError, 'outside the checkout'):
            verifier.repository_path(self.root, '../outside.ts')

    def test_lcov_counts_are_real_and_every_native_gap_fails(self):
        path = self.root / 'coverage/lcov.info'
        self.assertEqual(verifier.lcov_files(path, self.root), {'src/main.ts': 3})
        for counter in ('DA:1,0', 'FNDA:0,work', 'BRDA:1,0,0,0', 'BRDA:1,0,0,-'):
            path.write_text('SF:src/main.ts\n' + counter + '\n')
            with self.subTest(counter=counter), self.assertRaisesRegex(verifier.VerificationError, 'uncovered'):
                verifier.lcov_files(path, self.root)
        path.write_text('DA:1,1\n')
        with self.assertRaisesRegex(verifier.VerificationError, 'precede the source identity'):
            verifier.lcov_files(path, self.root)
        path.write_text('TN:no source\n')
        with self.assertRaisesRegex(verifier.VerificationError, 'no source records'):
            verifier.lcov_files(path, self.root)
        path.write_text('SF:src/main.ts\nLF:0\n')
        self.assertEqual(verifier.lcov_files(path, self.root), {'src/main.ts': 0})

    def test_cobertura_paths_branches_and_missing_data(self):
        path = self.root / 'coverage/shared.xml'
        self.assertEqual(verifier.cobertura_files(path, self.root), {'scripts/helper.py': 1, '.codex/skills/sonar-code-audit/scripts/verify_sonar.py': 1})
        for xml, diagnostic in [
            ('<coverage><class/></coverage>', 'no filename'),
            (self.xml('missing.py'), 'absent or ambiguous'),
            (self.xml(line='<line hits="0"/>'), 'uncovered lines'),
            (self.xml(line='<line hits="1" branch="true" condition-coverage="50% (1/2)"/>'), 'unknown conditions'),
            (self.xml(line='<line hits="1" branch="true"/>'), 'unknown conditions'),
            ('<coverage/>', 'no source records'),
        ]:
            path.write_text(xml)
            with self.subTest(diagnostic=diagnostic), self.assertRaisesRegex(verifier.VerificationError, diagnostic):
                verifier.cobertura_files(path, self.root)
        self.write('helper.py', 'another = 1\n')
        path.write_text(self.xml('helper.py').replace('<source>.</source>', '<source>scripts</source>'))
        with self.assertRaisesRegex(verifier.VerificationError, 'absent or ambiguous'):
            verifier.cobertura_files(path, self.root)
        path.write_text(self.xml(line=''))
        self.assertEqual(verifier.cobertura_files(path, self.root)['scripts/helper.py'], 0)

    def test_test_and_declaration_classification(self):
        for name in ('tests/unit.ts', '__tests__/case.js', 'test/unit.py', 'test_case.py', 'case_test.py', 'types.d.ts', 'types.d.mts', 'types.d.cts', 'entry.test.ts', 'entry.spec.js'):
            with self.subTest(name=name):
                self.assertTrue(verifier.is_test_or_declaration(name))
        self.assertFalse(verifier.is_test_or_declaration('src/entry.ts'))

    def test_complete_inventory_covers_nested_languages_and_shared_verifier(self):
        result = verifier.coverage_inventory(self.root, self.policy)
        self.assertEqual(result['eligibleFiles'], ['.codex/skills/sonar-code-audit/scripts/verify_sonar.py', 'scripts/helper.py', 'src/main.ts'])
        self.assertIn('src/main.ts', result['reportedFiles'])

    def test_coverage_policy_requires_real_reports_and_substantive_exact_exceptions(self):
        for policy in ([], {}, {'reports': []}, {'reports': 'file'}, {'reports': [1]},
                       {'reports': ['coverage/lcov.info'], 'nonExecutable': []},
                       {'reports': ['coverage/lcov.info'], 'nonExecutable': {'src/main.ts': 1}},
                       {'reports': ['coverage/lcov.info'], 'nonExecutable': {'src/main.ts': 'short'}},
                       {'reports': ['coverage/lcov.info'], 'nonExecutable': {'missing.ts': 'No authored executable statements in type declarations.'}}):
            self.write_policy(policy)
            with self.subTest(policy=policy), self.assertRaises(verifier.VerificationError):
                verifier.coverage_inventory(self.root, self.policy)

    def test_uncovered_eligible_files_and_executable_empty_records_are_rejected(self):
        self.write_policy({'reports': ['coverage/lcov.info']})
        with self.assertRaisesRegex(verifier.VerificationError, 'absent from native coverage'):
            verifier.coverage_inventory(self.root, self.policy)
        self.write_policy({'reports': ['coverage/lcov.info', 'coverage/shared.xml']})
        self.write('coverage/lcov.info', 'SF:src/main.ts\nLF:0\n')
        with self.assertRaisesRegex(verifier.VerificationError, 'empty|no executable|zero|No executable'):
            verifier.coverage_inventory(self.root, self.policy)

    def test_exact_non_executable_exception_does_not_erase_other_files(self):
        self.write('src/types.ts', 'export type Value = string;\n')
        subprocess.run(['git', '-C', str(self.root), 'add', 'src/types.ts'], check=True, capture_output=True)
        self.write_policy({'reports': ['coverage/lcov.info', 'coverage/shared.xml'], 'nonExecutable': {'src/types.ts': 'Type-only declarations; no authored executable statements.'}})
        result = verifier.coverage_inventory(self.root, self.policy)
        self.assertNotIn('src/types.ts', result['eligibleFiles'])
        self.assertIn('src/main.ts', result['eligibleFiles'])

    def test_test_harnesses_need_exact_reasons_and_matching_sonar_test_ownership(self):
        reason = 'Assertion-only installed consumer smoke test; not product implementation.'
        for harnesses in ([], {'src/main.ts': 1}, {'src/main.ts': 'short'}):
            self.write_policy({'reports': ['coverage/lcov.info', 'coverage/shared.xml'], 'testHarnesses': harnesses})
            with self.subTest(harnesses=harnesses), self.assertRaisesRegex(verifier.VerificationError, 'Test harnesses require'):
                verifier.coverage_inventory(self.root, self.policy)
        self.write_policy({'reports': ['coverage/lcov.info', 'coverage/shared.xml'], 'testHarnesses': {'src/main.ts': reason}, 'nonExecutable': {'src/main.ts': 'Type-only declarations; no executable statements.'}})
        with self.assertRaisesRegex(verifier.VerificationError, 'stale or non-executable'):
            verifier.coverage_inventory(self.root, self.policy)
        self.write('smoke.mjs', 'assert.equal(actual, expected);\n')
        subprocess.run(['git', '-C', str(self.root), 'add', 'smoke.mjs'], check=True, capture_output=True)
        self.write_policy({'reports': ['coverage/lcov.info', 'coverage/shared.xml'], 'testHarnesses': {'smoke.mjs': reason}})
        with self.assertRaisesRegex(verifier.VerificationError, 'not classified as a Sonar test'):
            verifier.coverage_inventory(self.root, self.policy)
        original = (self.root / 'sonar-project.properties').read_text()
        self.write('sonar-project.properties', original + 'sonar.tests=tests,smoke.mjs\nsonar.test.inclusions=tests/**,smoke.mjs\n')
        self.assertNotIn('smoke.mjs', verifier.coverage_inventory(self.root, self.policy)['eligibleFiles'])
        self.write('sonar-project.properties', original + 'sonar.tests=.\nsonar.test.inclusions=tests/**,smoke.mjs\n')
        self.assertEqual(verifier.coverage_inventory(self.root, self.policy)['testHarnesses'], {'smoke.mjs': reason})

    def test_repository_root_source_scope_and_restricted_test_roots_preserve_product_helpers(self):
        for properties in (
            'sonar.sources=.\nsonar.tests=tests\n',
            'sonar.sources=.\nsonar.tests=scripts\nsonar.test.inclusions=scripts/*.test.mjs\n',
            'sonar.sources=.\nsonar.tests=scripts\nsonar.test.exclusions=scripts/helper.py\n',
        ):
            self.write('sonar-project.properties', properties)
            with self.subTest(properties=properties):
                self.assertIn('scripts/helper.py', verifier.coverage_inventory(self.root, self.policy)['eligibleFiles'])

    def test_test_exclusion_cannot_be_claimed_as_a_completed_test_harness(self):
        self.write('smoke.mjs', 'assert.equal(actual, expected);\n')
        subprocess.run(['git', '-C', str(self.root), 'add', 'smoke.mjs'], check=True, capture_output=True)
        self.write_policy({'reports': ['coverage/lcov.info', 'coverage/shared.xml'], 'testHarnesses': {'smoke.mjs': 'Assertion-only installed consumer smoke test; not product implementation.'}})
        for properties in (
            'sonar.sources=.\nsonar.tests=.\nsonar.test.inclusions=smoke.mjs\nsonar.test.exclusions=smoke.mjs\n',
            'sonar.sources=.\nsonar.tests=.\nsonar.test.inclusions=other.mjs\n',
            'sonar.sources=.\nsonar.tests=tests\nsonar.test.inclusions=smoke.mjs\n',
        ):
            self.write('sonar-project.properties', properties)
            with self.subTest(properties=properties), self.assertRaisesRegex(verifier.VerificationError, 'not classified as a Sonar test'):
                verifier.coverage_inventory(self.root, self.policy)

    def test_native_coverage_cannot_hide_sonar_omission_test_reclassification_or_exclusion(self):
        variants = [
            'sonar.sources=src\n',
            'sonar.sources=src,scripts,.codex/skills/sonar-code-audit/scripts\nsonar.exclusions=src/**\n',
            'sonar.sources=src,scripts,.codex/skills/sonar-code-audit/scripts\nsonar.coverage.exclusions=scripts/**\n',
            'sonar.sources=src,scripts,.codex/skills/sonar-code-audit/scripts\nsonar.test.inclusions=src/**\n',
            'sonar.sources=src,scripts,.codex/skills/sonar-code-audit/scripts\nsonar.tests=scripts\n',
        ]
        for properties in variants:
            self.write('sonar-project.properties', properties)
            with self.subTest(properties=properties), self.assertRaisesRegex(verifier.VerificationError, 'omitted from Sonar'):
                verifier.coverage_inventory(self.root, self.policy)


class ProviderReports(unittest.TestCase):
    revision = 'a' * 40

    def metadata(self, pr=False):
        return {'key' if pr else 'name': '42' if pr else 'main', 'isMain': not pr,
                'commit': {'sha': self.revision}, 'analysisDate': '2026-12-13T00:00:00+0000'}

    def responses(self, pr=False):
        row = self.metadata(pr)
        return [ {'pullRequests' if pr else 'branches': [row]},
                 {'task': {'status': 'SUCCESS', 'componentKey': 'example', 'analysisId': 'analysis-1'}},
                 {'projectStatus': {'status': 'OK', 'conditions': []}},
                 {'issues': [], 'paging': {'total': 0}},
                 {'component': {'measures': [{'metric': key, 'value': value} for key, value in complete().items()]}},
                 {'pullRequests' if pr else 'branches': [dict(row)]} ]

    def test_exact_branch_and_pr_analysis_inventory(self):
        for scope in ({'branch': 'main'}, {'pullRequest': '42'}):
            client = verifier.Client('unit-test')
            with self.subTest(scope=scope), patch.object(client, 'read', side_effect=self.responses('pullRequest' in scope)):
                result = verifier.collect(client, 'example', scope, 'task-1', self.revision, 'main')
            self.assertEqual(result['analysisId'], 'analysis-1')
            self.assertEqual(result['failures'], [])
            self.assertEqual(result['revisionEvidence']['commit']['sha'], self.revision)

    def test_provider_metadata_requires_exact_unique_revision_and_timestamp(self):
        for rows in (None, [], [None], [self.metadata(), self.metadata()],
                     [{**self.metadata(), 'commit': None}], [{**self.metadata(), 'commit': {'sha': 'b' * 40}}],
                     [{**self.metadata(), 'analysisDate': None}], [{**self.metadata(), 'analysisDate': ''}]):
            client = verifier.Client('unit-test')
            with self.subTest(rows=rows), patch.object(client, 'read', return_value={'branches': rows}), self.assertRaises(verifier.VerificationError):
                verifier.revision_evidence(client, 'example', {'branch': 'main'}, self.revision)

    def test_collect_rejects_wrong_default_task_analysis_and_gate(self):
        variants = []
        rows = self.responses(); rows[0]['branches'][0]['isMain'] = False; variants.append(rows)
        for task in (None, {'status': 'PENDING'}, {'status': 'SUCCESS', 'componentKey': 'wrong'},
                     {'status': 'SUCCESS', 'componentKey': 'example'}, {'status': 'SUCCESS', 'componentKey': 'example', 'analysisId': ''}):
            rows = self.responses(); rows[1] = {'task': task}; variants.append(rows)
        for gate in (None, {}, {'conditions': None}):
            rows = self.responses(); rows[2] = {'projectStatus': gate}; variants.append(rows)
        for rows in variants:
            client = verifier.Client('unit-test')
            with self.subTest(rows=rows), patch.object(client, 'read', side_effect=rows), self.assertRaises(verifier.VerificationError):
                verifier.collect(client, 'example', {'branch': 'main'}, 'task-1', self.revision, 'main')

    def test_failed_gate_and_changed_scope_never_pass(self):
        rows = self.responses(); rows[2]['projectStatus']['status'] = 'ERROR'
        client = verifier.Client('unit-test')
        with patch.object(client, 'read', side_effect=rows):
            self.assertIn('Exact-analysis quality gate is not OK', verifier.collect(client, 'example', {'branch': 'main'}, 'task-1', self.revision)['failures'])
        rows = self.responses(); rows[-1]['branches'][0]['analysisDate'] = '2026-12-14T00:00:00+0000'
        with patch.object(client, 'read', side_effect=rows), self.assertRaisesRegex(verifier.VerificationError, 'scope changed'):
            verifier.collect(client, 'example', {'branch': 'main'}, 'task-1', self.revision)

    def test_report_scope_including_implicit_main_is_explicitly_authorized(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'report-task.txt'
            good = 'serverUrl=https://sonarcloud.io/\nprojectKey=example\nceTaskId=task-1\ndashboardUrl=https://sonarcloud.io/dashboard?id=example\n'
            path.write_text(good)
            self.assertEqual(verifier.report_task(path, 'example', {'branch': 'main'}, 'main')['ceTaskId'], 'task-1')
            for content in (good.replace('task-1', 'invalid task!'),
                            good.replace('https://sonarcloud.io/dashboard', 'http://sonarcloud.io/dashboard'),
                            good.replace('https://sonarcloud.io/dashboard', 'https://other.invalid/dashboard'),
                            good.replace('?id=example', '?id=wrong'),
                            good.replace('?id=example', '?id=example&pullRequest=42')):
                path.write_text(content)
                with self.subTest(content=content), self.assertRaises(verifier.VerificationError):
                    verifier.report_task(path, 'example', {'branch': 'main'}, 'main')
            path.write_text(good.replace('?id=example', '?id=example&branch=feature'))
            self.assertEqual(verifier.report_task(path, 'example', {'branch': 'feature'}, 'main')['ceTaskId'], 'task-1')


class CommandLine(RepositoryFixture):
    def call(self, arguments=None, token=True, failures=None, main_function=None):
        argv = ['verify_sonar.py', '--project', 'example', '--branch', 'main', '--revision', self.revision,
                '--default-branch', 'main', '--output', 'result.json']
        if arguments:
            argv.extend(arguments)
        self.write('.scannerwork/report-task.txt', 'serverUrl=https://sonarcloud.io\nprojectKey=example\nceTaskId=task-1\ndashboardUrl=https://sonarcloud.io/dashboard?id=example\n')
        result = {'project': 'example', 'failures': [] if failures is None else failures}
        environment = dict(os.environ)
        environment.pop('SONAR_TOKEN', None)
        if token:
            environment['SONAR_TOKEN'] = 'unit-test-only-credential'
        previous = Path.cwd()
        stream = io.StringIO()
        try:
            os.chdir(self.root)
            with patch.object(sys, 'argv', argv), patch.dict(os.environ, environment, clear=True), patch.object(verifier, 'collect', return_value=result), contextlib.redirect_stdout(stream):
                code = (main_function or verifier.main)()
        finally:
            os.chdir(previous)
        return code, json.loads((self.root / 'result.json').read_text()), stream.getvalue()

    def test_success_failure_missing_token_and_wrong_revisions(self):
        code, data, _ = self.call()
        self.assertEqual(code, 0)
        self.assertEqual(len(data['coverageInventory']['eligibleFiles']), 3)
        self.assertEqual(self.call(failures=['one open risk'])[0], 1)
        for extra, token, expected in [(['--revision', 'invalid'], True, 'full Git revision'),
                                       (['--revision', 'b' * 40], True, 'differs from checkout'),
                                       ([], False, 'SONAR_TOKEN is unavailable')]:
            code, data, printed = self.call(extra, token=token)
            self.assertEqual(code, 1)
            self.assertIn(expected, data['failures'][0])
            self.assertNotIn('unit-test-only-credential', printed)

    def test_pr_scope_and_safe_unknown_errors(self):
        arguments = ['verify_sonar.py', '--project', 'example', '--pull-request', '42', '--revision', self.revision,
                     '--default-branch', 'main', '--output', 'result.json']
        previous = Path.cwd()
        try:
            os.chdir(self.root)
            for error in (OSError('unit-test-only-credential'), json.JSONDecodeError('unit-test-only-credential', 'x', 0), verifier.ET.ParseError('unit-test-only-credential')):
                with patch.object(sys, 'argv', arguments), patch.object(verifier, 'coverage_inventory', side_effect=error), contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(verifier.main(), 1)
                data = json.loads((self.root / 'result.json').read_text())
                self.assertEqual(data['failures'], [type(error).__name__])
                self.assertNotIn('unit-test-only-credential', json.dumps(data))
            self.write('.scannerwork/report-task.txt', 'serverUrl=https://sonarcloud.io\nprojectKey=example\nceTaskId=task-1\ndashboardUrl=https://sonarcloud.io/dashboard?id=example&pullRequest=42\n')
            with patch.object(sys, 'argv', arguments), patch.dict(os.environ, {'SONAR_TOKEN': 'unit-test'}), patch.object(verifier, 'collect', return_value={'failures': []}) as collecting, contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(verifier.main(), 0)
            self.assertEqual(collecting.call_args.args[2], {'pullRequest': '42'})
        finally:
            os.chdir(previous)

    def test_actual_module_entrypoint_uses_the_same_native_and_provider_evidence(self):
        self.write('.scannerwork/report-task.txt', 'serverUrl=https://sonarcloud.io\nprojectKey=example\nceTaskId=task-1\ndashboardUrl=https://sonarcloud.io/dashboard?id=example\n')
        provider = ProviderReports()
        provider.revision = self.revision
        responses = [io.BytesIO(json.dumps(row).encode()) for row in provider.responses()]
        arguments = ['verify_sonar.py', '--project', 'example', '--branch', 'main', '--revision', self.revision,
                     '--default-branch', 'main', '--output', 'entrypoint.json']
        previous = Path.cwd()
        try:
            os.chdir(self.root)
            with patch.object(sys, 'argv', arguments), patch.dict(os.environ, {'SONAR_TOKEN': 'unit-test'}), patch('urllib.request.urlopen', side_effect=responses), contextlib.redirect_stdout(io.StringIO()), self.assertRaises(SystemExit) as exited:
                runpy.run_path(str(Path(verifier.__file__)), run_name='__main__')
            self.assertEqual(exited.exception.code, 0)
            self.assertEqual(json.loads((self.root / 'entrypoint.json').read_text())['analysisId'], 'analysis-1')
        finally:
            os.chdir(previous)


if __name__ == '__main__':
    unittest.main()
