import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    fixNodeEsmRelativeImports,
    packageCommand,
    resolveImportSpecifier,
    runSmokePackage,
    runStandaloneBuild,
} from '../scripts/smoke-package-lib.mjs';
import { systemTarCommand, verifyTarballContents } from '../scripts/smoke-package-checks.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
const execute = vi.mocked(execFileSync);
const roots = [];
const members = [
    'package/package.json',
    'package/README.md',
    'package/LICENSE',
    'package/dist/index.js',
    'package/dist/index.d.ts',
];
function fixture(pkg = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'core-tooling-'));
    roots.push(root);
    fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ name: 'core-fixture', version: '1.0.0', ...pkg }),
    );
    return root;
}
afterEach(() => {
    vi.restoreAllMocks();
    execute.mockReset();
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function respond(command, args) {
    if (args[0] === '-tf') return members.join('\n');
    if (args[0] === 'pack') return '\n  core-fixture-1.0.0.tgz  \n';
    return '';
}

describe('standalone package tooling', () => {
    it('selects platform tools and resolves root and explicit public subpaths', () => {
        expect(systemTarCommand('win32')).toBe(String.raw`C:\Windows\System32\tar.exe`);
        expect(systemTarCommand('linux')).toBe('/usr/bin/tar');
        expect(systemTarCommand()).toBe('/usr/bin/tar');
        expect(packageCommand('win32')).toBe('npm.cmd');
        expect(packageCommand('linux')).toBe('npm');
        expect(packageCommand()).toBe('npm');
        expect(resolveImportSpecifier('owner')).toBe('owner');
        expect(resolveImportSpecifier('owner', '')).toBe('owner');
        expect(resolveImportSpecifier('owner', './feature')).toBe('owner/feature');
        expect(resolveImportSpecifier('owner', 'feature')).toBe('owner/feature');
    });
    it('normalizes only resolvable extensionless relative ESM imports', () => {
        const root = fixture();
        fixNodeEsmRelativeImports(path.join(root, 'absent'));
        fs.mkdirSync(path.join(root, 'folder'));
        fs.writeFileSync(path.join(root, 'folder/index.js'), 'export {};');
        fs.writeFileSync(path.join(root, 'value.js'), 'export {};');
        fs.writeFileSync(path.join(root, 'ignored.txt'), 'private');
        fs.writeFileSync(path.join(root, 'types.d.ts'), "export * from './value';");
        const input =
            "export * from './folder';\nimport './value';\nimport './value.js';\nimport './absent';\nexport * from 'external';";
        fs.writeFileSync(path.join(root, 'index.js'), input);
        fixNodeEsmRelativeImports(root);
        expect(fs.readFileSync(path.join(root, 'index.js'), 'utf8')).toBe(
            input.replace("'./folder'", "'./folder/index.js'").replace("'./value'", "'./value.js'"),
        );
        expect(fs.readFileSync(path.join(root, 'types.d.ts'), 'utf8')).toContain("'./value.js'");
        fixNodeEsmRelativeImports(root);
    });
    it('builds isolated declarations, invokes optional normalization and cleans temporary config on failure', () => {
        const root = fixture();
        execute.mockImplementation(respond);
        runStandaloneBuild(root, 'npm');
        expect(execute).toHaveBeenCalledWith(
            'npm',
            ['run', 'build'],
            expect.objectContaining({ cwd: root }),
        );
        fs.writeFileSync(path.join(root, 'tsconfig.build.json'), '{}');
        fs.mkdirSync(path.join(root, 'scripts'));
        fs.writeFileSync(path.join(root, 'scripts/fix-node-esm-relative-imports.ts'), '');
        runStandaloneBuild(root, 'npm');
        expect(execute).toHaveBeenCalledWith(
            'npm',
            [
                'exec',
                '--',
                'tsx',
                path.join(root, 'scripts/fix-node-esm-relative-imports.ts'),
                'dist',
            ],
            expect.any(Object),
        );
        fs.unlinkSync(path.join(root, 'scripts/fix-node-esm-relative-imports.ts'));
        runStandaloneBuild(root, 'npm');
        expect(fs.existsSync(path.join(root, '.smoke-tsconfig.build.json'))).toBe(false);
        execute.mockImplementation(() => {
            throw new Error('compiler failed');
        });
        expect(() => runStandaloneBuild(root, 'npm')).toThrow('compiler failed');
        expect(fs.existsSync(path.join(root, '.smoke-tsconfig.build.json'))).toBe(false);
    });
    it('rejects missing declarations and private members while honoring declared export entries', () => {
        execute.mockReturnValue(members.join('\n'));
        verifyTarballContents('fixture.tgz', {
            main: './dist/index.js',
            types: './dist/index.d.ts',
            exports: {
                '.': { import: './dist/index.js', types: './dist/index.d.ts' },
                './string': './dist/index.js',
                './null': null,
                './empty': {},
            },
        });
        verifyTarballContents('fixture.tgz', {});
        expect(execute).toHaveBeenCalledWith('/usr/bin/tar', ['-tf', 'fixture.tgz'], {
            encoding: 'utf8',
        });
        execute.mockReturnValue(members.filter((name) => !name.endsWith('.d.ts')).join('\n'));
        expect(() => verifyTarballContents('fixture.tgz', { types: './dist/index.d.ts' })).toThrow(
            'missing required path',
        );
        for (const member of [
            'tests/private.ts',
            'coverage/lcov.info',
            'node_modules/private.js',
            '.env',
            'src/private.ts',
            'scripts/private.mjs',
            '.github/private.yml',
            'README.standalone.md',
            'prompts/private.md',
            'logs/PROMPT_LOG.txt',
        ]) {
            execute.mockReturnValue([...members, `package/${member}`].join('\n'));
            expect(() => verifyTarballContents('fixture.tgz', {})).toThrow('unwanted path');
        }
    });
    it('verifies exact packed consumer manifests and generated runtime/type probes', () => {
        const root = fixture({
            dependencies: {
                '@signalsafe/owner': '^1.0.0',
                '@signalsafe/local': 'file:vendor/owner.tgz',
                unrelated: '^2.0.0',
            },
            peerDependencies: { react: '^18', 'react-dom': '^18' },
            devDependencies: {
                react: '18.3.1',
                typescript: '7.0.2',
                '@types/react': '18.3.0',
                '@types/react-dom': '18.3.0',
            },
        });
        fs.mkdirSync(path.join(root, 'docs/examples'), { recursive: true });
        fs.writeFileSync(path.join(root, 'docs/examples/first.ts'), 'export const first = 1;');
        fs.writeFileSync(path.join(root, 'docs/examples/second.ts'), 'export const second = 2;');
        let consumer;
        let manifest;
        const probes = [];
        execute.mockImplementation((command, args, options) => {
            if (args[0] === 'install') {
                consumer = options.cwd;
                manifest = JSON.parse(fs.readFileSync(path.join(consumer, 'package.json'), 'utf8'));
            }
            if (command === process.execPath || command === 'npx') {
                const probe = args[0].endsWith('verify-runtime.mjs')
                    ? args[0]
                    : path.join(consumer, 'consumer.ts');
                probes.push(fs.readFileSync(probe, 'utf8'));
            }
            return respond(command, args);
        });
        runSmokePackage(
            {
                runtimeChecks: [
                    { exports: ['default', 'TreeSpecDecisionView'] },
                    { subpath: './feature', exports: ['named'] },
                ],
                typecheckSubpaths: ['.', './feature'],
                examples: ['first.ts', 'second.ts'],
            },
            root,
        );
        expect(manifest.dependencies).toEqual({
            'core-fixture': expect.stringContaining('file:'),
            '@signalsafe/owner': '^1.0.0',
            '@signalsafe/local': `file:${path.join(root, 'vendor/owner.tgz')}`,
            react: '18.3.1',
            'react-dom': '^18',
        });
        expect(manifest.overrides).toEqual({ '@signalsafe/local': '$@signalsafe/local' });
        expect(execute).toHaveBeenCalledWith(
            process.execPath,
            [path.join(consumer, 'examples-dist/first.js')],
            expect.objectContaining({ cwd: consumer }),
        );
        expect(execute).toHaveBeenCalledWith(
            process.execPath,
            [path.join(consumer, 'examples-dist/second.js')],
            expect.objectContaining({ cwd: consumer }),
        );
        expect(manifest.devDependencies).toEqual({
            typescript: '7.0.2',
            '@types/react': '18.3.0',
            '@types/react-dom': '18.3.0',
        });
        expect(probes[0]).toContain('await import("core-fixture/feature")');
        expect(probes[0]).toContain('missing export TreeSpecDecisionView');
        expect(probes[1]).toContain('import type * as Smoke1 from "core-fixture/feature"');
        expect(execute).toHaveBeenCalledWith(
            process.execPath,
            [path.join(consumer, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json'],
            expect.objectContaining({ cwd: consumer }),
        );
        expect(fs.existsSync(consumer)).toBe(false);
    });
    it('retains supported fallback compiler/types and optional consumer probes', () => {
        const root = fixture({ peerDependencies: { react: '^18' } });
        const manifests = [];
        execute.mockImplementation((command, args, options) => {
            if (args[0] === 'install')
                manifests.push(
                    JSON.parse(fs.readFileSync(path.join(options.cwd, 'package.json'), 'utf8')),
                );
            return respond(command, args);
        });
        runSmokePackage({ typecheckSubpaths: ['.'] }, root);
        expect(manifests[0].devDependencies).toEqual({
            typescript: '^5.4.2',
            '@types/react': '^18.2.66',
            '@types/react-dom': '^18.2.22',
        });
        runSmokePackage({}, fixture());
        runSmokePackage({ typecheckSubpaths: ['.'] }, fixture());
        expect(manifests[1].devDependencies).toEqual({});
        expect(manifests[2].devDependencies).toEqual({ typescript: '^5.4.2' });
    });
    it('fails closed on malformed pack output and cleans consumers after install failure', () => {
        const root = fixture();
        let packDirectory;
        execute.mockImplementation((command, args) => {
            if (args[0] === 'pack') packDirectory = args[3];
            return '';
        });
        expect(() => runSmokePackage({}, root)).toThrow('npm pack did not return a tarball name');
        expect(fs.existsSync(packDirectory)).toBe(false);
        let consumer;
        execute.mockImplementation((command, args, options) => {
            if (args[0] === 'install') {
                consumer = options.cwd;
                throw new Error('install failed');
            }
            return respond(command, args);
        });
        expect(() => runSmokePackage({}, root)).toThrow('install failed');
        expect(fs.existsSync(consumer)).toBe(false);
    });
});
