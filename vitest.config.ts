import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: [
            'tests/**/*.test.ts',
            'tests/**/*.test.mjs',
            'scripts/migrate-input-json.test.mjs',
        ],
        coverage: {
            provider: 'v8',
            thresholds: {
                'src/**': { statements: 100, branches: 100, functions: 100, lines: 100 },
            },
            include: [
                'src/**',
                'scripts/audit-dependencies.mjs',
                'scripts/clean-dist.mjs',
                'scripts/check-module-boundaries.mjs',
                'scripts/check-package-artifacts.mjs',
                'scripts/export-device-schema.mjs',
                'scripts/export-device-fixtures.mjs',
                'scripts/migrate-input-json.mjs',
            ],
            exclude: ['src/**/*.d.ts'],
            reporter: ['text', 'lcov'],
            reportsDirectory: 'coverage',
        },
    },
});
