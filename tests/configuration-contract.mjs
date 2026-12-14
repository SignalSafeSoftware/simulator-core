import assert from 'node:assert/strict';
import { test } from 'node:test';
import configuration from '../vitest.config.ts';

test('the owning suite enforces complete runtime, tooling and example coverage', () => {
    assert.equal(configuration.test.environment, 'node');
    assert.deepEqual(configuration.test.include, [
        'tests/**/*.test.ts',
        'tests/**/*.test.mjs',
        'scripts/migrate-input-json.test.mjs',
    ]);
    assert.equal(configuration.test.coverage.provider, 'v8');
    assert.deepEqual(configuration.test.coverage.thresholds, {
        perFile: true,
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
    });
    assert.deepEqual(configuration.test.coverage.include, [
        'src/**',
        'scripts/*.mjs',
        'docs/examples/*.ts',
        'vitest.config.*',
    ]);
    assert.deepEqual(configuration.test.coverage.exclude, ['src/**/*.d.ts', 'scripts/*.test.mjs']);
    assert.ok(configuration.test.coverage.reporter.includes('lcov'));
    assert.equal(configuration.test.coverage.reportsDirectory, 'coverage');
});
