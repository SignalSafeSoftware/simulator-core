import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    manifest: undefined,
    entries: [],
    copied: vi.fn(),
    directories: vi.fn(),
    written: vi.fn(),
    execute: vi.fn(),
}));
vi.mock('node:fs', () => ({
    existsSync: vi.fn(() => state.manifest !== undefined),
    readFileSync: vi.fn(() => JSON.stringify(state.manifest)),
    copyFileSync: state.copied,
    mkdirSync: state.directories,
    writeFileSync: state.written,
    readdirSync: vi.fn(() => state.entries),
}));
vi.mock('node:child_process', () => ({ execFileSync: state.execute }));
const originalArguments = process.argv;
const root = resolve(import.meta.dirname, '..');
beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    state.manifest = undefined;
    state.entries = [];
});
afterEach(() => {
    process.argv = originalArguments;
});

describe('isolated packed-runtime cohort preparation', () => {
    it('requires both artifact and consumer locations', async () => {
        for (const args of [[], ['/artifacts']]) {
            process.argv = [process.execPath, 'prepare-runtime-consumer.mjs', ...args];
            vi.resetModules();
            await expect(import('../scripts/prepare-runtime-consumer.mjs')).rejects.toThrow(
                'artifact and consumer',
            );
        }
        expect(state.written).not.toHaveBeenCalled();
    });
    it('generates exact file dependencies and override references from tarball manifests', async () => {
        process.argv = [
            process.execPath,
            'prepare-runtime-consumer.mjs',
            '/artifacts',
            '/consumer',
        ];
        state.entries = ['core.tgz', 'tree.tgz', 'release.sha256'];
        state.execute.mockImplementation((_command, args) =>
            JSON.stringify({
                name: args[1].endsWith('/core.tgz')
                    ? '@signalsafe/simulator-core'
                    : '@signalsafe/tree-spec',
            }),
        );
        await import('../scripts/prepare-runtime-consumer.mjs');
        expect(state.execute).toHaveBeenCalledTimes(2);
        expect(state.execute).toHaveBeenCalledWith(
            'tar',
            ['-xOf', '/artifacts/core.tgz', 'package/package.json'],
            { encoding: 'utf8' },
        );
        expect(state.directories).toHaveBeenCalledWith('/consumer', { recursive: true });
        expect(JSON.parse(state.written.mock.calls[0][1])).toEqual({
            name: 'simulator-runtime-consumer',
            private: true,
            type: 'module',
            dependencies: {
                '@signalsafe/simulator-core': 'file:/artifacts/core.tgz',
                '@signalsafe/tree-spec': 'file:/artifacts/tree.tgz',
            },
            overrides: {
                '@signalsafe/simulator-core': '$@signalsafe/simulator-core',
                '@signalsafe/tree-spec': '$@signalsafe/tree-spec',
            },
        });
    });
    it('requires a destination and copies only allowlisted local artifact bytes', async () => {
        process.argv = [process.execPath, 'copy-runtime-artifacts.mjs'];
        await expect(import('../scripts/copy-runtime-artifacts.mjs')).rejects.toThrow(
            'destination',
        );
        expect(state.directories).not.toHaveBeenCalled();
        process.argv.push('/destination');
        vi.resetModules();
        await import('../scripts/copy-runtime-artifacts.mjs');
        expect(state.copied).not.toHaveBeenCalled();
        state.manifest = { 'vendor/npm/owner.tgz': 'hash', 'vendor/npm/other.tgz': 'other' };
        vi.resetModules();
        await import('../scripts/copy-runtime-artifacts.mjs');
        expect(state.copied.mock.calls).toEqual([
            [resolve(root, 'vendor/npm/owner.tgz'), '/destination/owner.tgz'],
            [resolve(root, 'vendor/npm/other.tgz'), '/destination/other.tgz'],
        ]);
    });
});
