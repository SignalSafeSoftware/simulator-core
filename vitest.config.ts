import { defineConfig } from 'vitest/config';

const configuration = defineConfig({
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
                perFile: true,
                statements: 100,
                branches: 100,
                functions: 100,
                lines: 100,
            },
            include: ['src/**', 'scripts/*.mjs', 'docs/examples/*.ts', 'vitest.config.*'],
            exclude: ['src/**/*.d.ts', 'scripts/*.test.mjs'],
            reporter: ['text', 'lcov'],
            reportsDirectory: 'coverage',
        },
    },
});

export default configuration;
