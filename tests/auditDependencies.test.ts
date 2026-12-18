import assert from 'node:assert/strict';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawnSync: state.spawn }));
import { auditDependencies, createAuditLock } from '../scripts/audit-dependencies.mjs';

const entry = (name: string, version: string, range = version): string =>
    `"${name}@${range}":\n  version: "${version}"\n  resolution: "${name}@npm:${version}"\n  checksum: 10c0/${'a'.repeat(128)}\n`;
const header = '__metadata:\n  version: 10\n';

describe('complete committed dependency audit', () => {
    it('retains all versions, aliases and packages for non-host platforms', () => {
        const source =
            header +
            [
                entry('picomatch', '4.0.7', '^4.0.4'),
                entry('picomatch', '4.0.7', '^4.0.7'),
                entry('picomatch', '3.0.1'),
                entry('@typescript/typescript-win32-x64', '7.0.2').replace(
                    /checksum: .+/,
                    'conditions: os=win32 & cpu=x64',
                ),
                entry('@typescript/typescript-linux-x64', '7.0.2'),
                entry('picomatch', '4.0.7').replace(
                    'picomatch@4.0.7',
                    'discovery@npm:picomatch@4.0.7',
                ),
            ].join('\n');
        const { manifest, lock } = createAuditLock(source);
        expect(Object.values(manifest.dependencies)).toEqual([
            'npm:picomatch@4.0.7',
            'npm:picomatch@3.0.1',
            'npm:@typescript/typescript-win32-x64@7.0.2',
            'npm:@typescript/typescript-linux-x64@7.0.2',
        ]);
        expect(lock.packages['']?.dependencies).toEqual(manifest.dependencies);
        expect(Object.keys(lock.packages)).toHaveLength(5);
        expect(lock.packages['node_modules/locked-1']?.name).toBe('picomatch');
    });

    it('rejects malformed, untrusted and identity-mismatched inventory', () => {
        const valid = header + entry('picomatch', '4.0.7');
        for (const source of [
            '',
            'broken: [invalid',
            valid.replace('@npm:', '@file:'),
            valid.replace('@npm:', '@https://untrusted.invalid/'),
            valid.replace('@npm:4.0.7', '@npm:4.0.8'),
            valid.replace('10c0/', 'broken'),
            valid.replace('version: "4.0.7"', 'version "invalid"'),
        ]) {
            expect(() => createAuditLock(source)).toThrow();
        }
    });

    it.each([0, 1, 2, 7])('propagates scanner status %s with all advisory scopes', (status) => {
        state.spawn.mockReturnValue({ status, signal: null });
        expect(auditDependencies('/tool/npm-cli.js')).toBe(status);
        expect(state.spawn).toHaveBeenLastCalledWith(
            expect.any(String),
            expect.arrayContaining([
                'audit',
                '--package-lock-only',
                '--audit-level=info',
                '--include=dev',
                '--include=optional',
                '--include=peer',
                '--json',
            ]),
            expect.objectContaining({ stdio: 'inherit' }),
        );
    });

    it('fails closed for invalid clients, process/network errors and interrupted scans', () => {
        expect(() => auditDependencies('/bin/yarn.js')).toThrow();
        state.spawn.mockReturnValue({ error: new Error('registry unavailable') });
        expect(() => auditDependencies('/tool/npm-cli.js')).toThrow('registry unavailable');
        state.spawn.mockReturnValue({ status: null, signal: 'SIGTERM' });
        expect(() => auditDependencies('/tool/npm-cli.js')).toThrow('must complete');
        state.spawn.mockReturnValue({ status: null, signal: null });
        expect(() => auditDependencies('/tool/npm-cli.js')).toThrow(assert.AssertionError);
    });
});

it('uses the configured npm client and invokes its CLI only for its owning entry point', async () => {
    const previousArguments = process.argv;
    const previousCode = process.exitCode;
    vi.stubEnv('npm_execpath', '/tool/npm-cli.js');
    state.spawn.mockReturnValue({ status: 0, signal: null });
    try {
        expect(auditDependencies()).toBe(0);
        process.argv = [
            process.execPath,
            new URL('../scripts/audit-dependencies.mjs', import.meta.url).pathname,
        ];
        vi.resetModules();
        await import('../scripts/audit-dependencies.mjs');
        expect(process.exitCode).toBe(0);
        process.argv = [process.execPath];
        vi.resetModules();
        await import('../scripts/audit-dependencies.mjs');
    } finally {
        process.argv = previousArguments;
        process.exitCode = previousCode;
        vi.unstubAllEnvs();
    }
});
