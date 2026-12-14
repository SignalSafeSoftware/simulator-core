import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceJsonSchema } from '../dist/internal/deviceJsonRules.js';
import { validateDeviceJson } from '../dist/validateDeviceJson.js';

const state = vi.hoisted(() => ({
    files: new Map(),
    readFailure: undefined,
    entries: [],
    removed: vi.fn(),
    written: vi.fn(),
}));
vi.mock('node:fs', () => ({
    readFileSync: vi.fn((file) => {
        if (state.readFailure !== undefined) throw state.readFailure;
        if (!state.files.has(String(file))) throw new Error(`Unexpected fixture read: ${file}`);
        return state.files.get(String(file));
    }),
    readdirSync: vi.fn(() => state.entries),
    rmSync: state.removed,
    writeFileSync: state.written,
}));

const root = resolve(import.meta.dirname, '..');
const artifact = 'vendor/npm/package.tgz';
const load = (name) => import(`../scripts/${name}.mjs`);
const manifest = (value) => state.files.set(resolve(root, 'package.json'), JSON.stringify(value));

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    state.files.clear();
    state.readFailure = undefined;
    state.entries = [];
});

describe('production build and validation tools', () => {
    it('cleans obsolete build outputs from the owning package', async () => {
        await load('clean-dist');
        expect(state.removed).toHaveBeenCalledWith(resolve(root, 'dist') + '/', {
            recursive: true,
            force: true,
        });
    });

    it('verifies registered artifact bytes and accepts a registry-only release', async () => {
        const output = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            manifest({ name: 'fixture', dependencies: { package: '^1.0.0' } });
            await load('check-package-artifacts');
            expect(output).toHaveBeenLastCalledWith('Verified 0 local artifacts for fixture.');
            vi.resetModules();
            const contents = 'sealed package bytes';
            manifest({ name: 'fixture', dependencies: { package: `file:${artifact}` } });
            state.files.set(resolve(root, artifact), contents);
            state.files.set(
                resolve(root, 'vendor/npm/manifest.json'),
                JSON.stringify({ [artifact]: createHash('sha256').update(contents).digest('hex') }),
            );
            await load('check-package-artifacts');
            expect(output).toHaveBeenLastCalledWith('Verified 1 local artifacts for fixture.');
        } finally {
            output.mockRestore();
        }
    });

    it.each(['unmanaged', 'changed', 'stale', 'release'])(
        'rejects %s local artifact states',
        async (condition) => {
            manifest({ name: 'fixture', dependencies: { package: `file:${artifact}` } });
            state.files.set(resolve(root, artifact), 'changed bytes');
            state.files.set(
                resolve(root, 'vendor/npm/manifest.json'),
                JSON.stringify({ [artifact]: 'invalid hash' }),
            );
            if (condition === 'unmanaged') {
                manifest({ dependencies: { package: 'file:outside/package.tgz' } });
            }
            if (condition === 'stale') {
                const hash = createHash('sha256').update('changed bytes').digest('hex');
                state.files.set(
                    resolve(root, 'vendor/npm/manifest.json'),
                    JSON.stringify({ [artifact]: hash, 'vendor/npm/stale.tgz': hash }),
                );
            }
            const original = process.argv;
            if (condition === 'release') process.argv = [...original, '--release'];
            try {
                await expect(load('check-package-artifacts')).rejects.toThrow();
            } finally {
                process.argv = original;
            }
        },
    );

    it('checks actual module owners and rejects forwarding, barrels and invalid imports', async () => {
        manifest({ name: '@signalsafe/simulator-core' });
        state.entries = ['valid.ts', 'owner.ts'];
        state.files.set(resolve(root, 'src/valid.ts'), "import { x } from './owner.js';");
        state.files.set(resolve(root, 'src/owner.ts'), 'export const x = 1;');
        await load('check-module-boundaries');
        vi.resetModules();
        manifest({ name: '@signalsafe/simulator-react' });
        state.entries = ['index.ts', 'apps/local.tsx', 'bad.ts'];
        state.files.set(resolve(root, 'src/index.ts'), 'export const x = 1;');
        state.files.set(resolve(root, 'src/apps/local.tsx'), 'export const app = 1;');
        state.files.set(
            resolve(root, 'src/bad.ts'),
            "export { x } from './index.js';\nimport './missing.js';\nimport 'external';\nimport '@signalsafe/simulator-react';\nimport '@signalsafe/simulator-react/view';",
        );
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const code = process.exitCode;
        try {
            await load('check-module-boundaries');
            expect(process.exitCode).toBe(1);
            const message = error.mock.calls.flat().join('\n');
            for (const expected of [
                'forwarding exports',
                'barrel files',
                'feature directory',
                'unresolved source import',
                'owners directly',
                'public package entry',
            ]) {
                expect(message).toContain(expected);
            }
        } finally {
            process.exitCode = code;
            error.mockRestore();
        }
    });

    it.each([
        "export * from './owner.js';",
        "export type * from './owner.js';",
        "export * as namespace from './owner.js';",
        "export type * as namespace from './owner.js';",
        "export { x } from './owner.js';",
        "export type { X } from './owner.js';",
    ])('rejects each explicit forwarding form: %s', async (forwarding) => {
        manifest({ name: '@signalsafe/simulator-core' });
        state.entries = ['forwarded.ts', 'owner.ts'];
        state.files.set(resolve(root, 'src/forwarded.ts'), forwarding);
        state.files.set(resolve(root, 'src/owner.ts'), 'export const x = 1;');
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const code = process.exitCode;
        try {
            await load('check-module-boundaries');
            expect(process.exitCode).toBe(1);
            expect(error.mock.calls.flat().join('\n')).toContain('forwarding exports');
        } finally {
            process.exitCode = code;
            error.mockRestore();
        }
    });

    it('exports the canonical device schema as valid JSON', async () => {
        const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        try {
            await load('export-device-schema');
            expect(JSON.parse(output.mock.calls[0][0])).toEqual(deviceJsonSchema);
        } finally {
            output.mockRestore();
        }
    });

    it('exports accepted base inputs and truthful boundary-case fixtures', async () => {
        const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        try {
            await load('export-device-fixtures');
            const fixtures = JSON.parse(output.mock.calls[0][0]);
            expect(() => validateDeviceJson(fixtures.base)).not.toThrow();
            expect(() => validateDeviceJson(fixtures.calls_base)).not.toThrow();
            expect(fixtures.cases.length).toBeGreaterThan(100);
            expect(fixtures.cases.some((entry) => entry.accepted)).toBe(true);
            expect(fixtures.cases.some((entry) => !entry.accepted)).toBe(true);
            const mixed = fixtures.cases.find((entry) => entry.name === 'mixed-phone-collections');
            assert.ok(mixed);
            expect(mixed.accepted).toBe(false);
            expect(() => validateDeviceJson(mixed.value)).toThrow();
        } finally {
            output.mockRestore();
        }
    });
});

it.each(['output', 'preview', 'unchanged', 'invalid-json', 'invalid-args', 'non-error-failure'])(
    'preserves offline migration CLI behavior for %s',
    async (condition) => {
        const originalArgv = process.argv;
        const originalCode = process.exitCode;
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const source = resolve(root, 'input-fixture.json');
        const destination = resolve(root, 'output-fixture.json');
        state.files.set(
            source,
            JSON.stringify(
                condition === 'unchanged'
                    ? {}
                    : {
                          start_node: 'a',
                          nodes: { a: { options: [] } },
                          transitions: [],
                      },
            ),
        );
        if (condition === 'non-error-failure') state.readFailure = 'fixture I/O failure';
        if (condition === 'invalid-json') state.files.set(source, 'invalid JSON');
        process.argv = [process.execPath, resolve(root, 'scripts/migrate-input-json.mjs'), source];
        if (condition === 'output') process.argv.push('--output', destination);
        if (condition === 'invalid-args') process.argv.push('--invalid');
        try {
            await load('migrate-input-json');
            if (condition === 'output') {
                expect(state.written).toHaveBeenCalledWith(
                    destination,
                    expect.stringContaining('choices'),
                    { flag: 'wx' },
                );
                expect(process.exitCode).toBe(originalCode);
            } else if (condition === 'preview') {
                expect(state.written).not.toHaveBeenCalled();
                expect(process.exitCode).toBe(1);
            } else if (condition === 'unchanged') {
                expect(process.exitCode).toBe(originalCode);
            } else {
                expect(process.exitCode).toBe(2);
                expect(error).toHaveBeenCalled();
                if (condition === 'non-error-failure')
                    expect(error).toHaveBeenCalledWith('fixture I/O failure');
            }
        } finally {
            process.argv = originalArgv;
            process.exitCode = originalCode;
            log.mockRestore();
            error.mockRestore();
        }
    },
);
