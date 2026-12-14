import { execFileSync } from 'node:child_process';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyRuntimeArtifacts } from '../scripts/copy-runtime-artifacts.mjs';
import { prepareRuntimeConsumer } from '../scripts/prepare-runtime-consumer.mjs';
import { runtimeDirectory, runtimeTarball } from '../scripts/runtime-tool-paths.mjs';
import { systemTarCommand } from '../scripts/smoke-package-checks.mjs';

const roots = [];
const originalArguments = process.argv;
const root = resolve(import.meta.dirname, '..');
function fixture() {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'core-runtime-tooling-')));
    roots.push(directory);
    return directory;
}
function artifact(directory, name, packageName) {
    const source = join(fixture(), 'package');
    mkdirSync(source);
    writeFileSync(join(source, 'package.json'), JSON.stringify({ name: packageName }));
    execFileSync(systemTarCommand(), [
        '-czf',
        join(directory, name),
        '-C',
        resolve(source, '..'),
        'package',
    ]);
}
afterEach(() => {
    process.argv = originalArguments;
    vi.unstubAllEnvs();
    for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('isolated packed-runtime cohort preparation', () => {
    it('requires an explicit runner root and closed directory names', () => {
        vi.stubEnv('RUNNER_TEMP', undefined);
        expect(() => runtimeDirectory('runtime-artifacts')).toThrow('absolute RUNNER_TEMP');
        vi.stubEnv('RUNNER_TEMP', 'relative');
        expect(() => runtimeDirectory('runtime-artifacts')).toThrow('absolute RUNNER_TEMP');
        expect(() => runtimeDirectory('other')).toThrow('Unknown runtime cohort');
        const temporary = fixture();
        vi.stubEnv('RUNNER_TEMP', temporary);
        const target = runtimeDirectory('runtime-artifacts');
        expect(target).toBe(join(temporary, 'runtime-artifacts'));
        expect(runtimeDirectory('runtime-artifacts')).toBe(target);
    });

    it('rejects linked runner directories before using their contents', () => {
        const temporary = fixture();
        vi.stubEnv('RUNNER_TEMP', temporary);
        const outside = fixture();
        symlinkSync(outside, join(temporary, 'runtime-artifacts'));
        expect(() => runtimeDirectory('runtime-artifacts')).toThrow('symbolic links');
        expect(() => runtimeTarball(join(temporary, 'runtime-artifacts'), 'owner.tgz')).toThrow(
            'symbolic links',
        );
        expect(existsSync(join(outside, 'package.json'))).toBe(false);
    });

    it('accepts only regular tarballs directly inside their validated directory', () => {
        const directory = fixture();
        writeFileSync(join(directory, 'owner.tgz'), 'owner bytes');
        expect(runtimeTarball(directory, 'owner.tgz')).toBe(join(directory, 'owner.tgz'));
        expect(() => runtimeTarball(directory, 'nested/owner.tgz')).toThrow(
            'single runtime tarball',
        );
        symlinkSync(join(directory, 'owner.tgz'), join(directory, 'linked.tgz'));
        expect(() => runtimeTarball(directory, 'linked.tgz')).toThrow('regular files');
        mkdirSync(join(directory, 'directory.tgz'));
        expect(() => runtimeTarball(directory, 'directory.tgz')).toThrow('regular files');
    });

    it('copies only declared owner bytes and refuses to replace existing output', () => {
        const temporary = fixture();
        vi.stubEnv('RUNNER_TEMP', temporary);
        const owner = fixture();
        copyRuntimeArtifacts(owner);
        const source = join(owner, 'vendor/npm');
        mkdirSync(source, { recursive: true });
        writeFileSync(join(source, 'owner.tgz'), 'exact artifact bytes');
        writeFileSync(
            join(source, 'manifest.json'),
            JSON.stringify({ 'vendor/npm/owner.tgz': 'hash' }),
        );
        copyRuntimeArtifacts(owner);
        const target = join(temporary, 'runtime-artifacts/owner.tgz');
        expect(readFileSync(target, 'utf8')).toBe('exact artifact bytes');
        expect(() => copyRuntimeArtifacts(owner)).toThrow('EEXIST');
        expect(readFileSync(target, 'utf8')).toBe('exact artifact bytes');
        writeFileSync(join(source, 'manifest.json'), JSON.stringify({ 'other/owner.tgz': 'hash' }));
        expect(() => copyRuntimeArtifacts(owner)).toThrow('declared in vendor/npm');
    });

    it('rejects linked owner manifests and vendor directories', () => {
        const temporary = fixture();
        vi.stubEnv('RUNNER_TEMP', temporary);
        const owner = fixture();
        mkdirSync(join(owner, 'vendor/npm'), { recursive: true });
        const manifest = join(fixture(), 'manifest.json');
        writeFileSync(manifest, '{}');
        symlinkSync(manifest, join(owner, 'vendor/npm/manifest.json'));
        expect(() => copyRuntimeArtifacts(owner)).toThrow('manifest must not use symbolic links');
        rmSync(join(owner, 'vendor/npm'), { recursive: true });
        symlinkSync(resolve(manifest, '..'), join(owner, 'vendor/npm'));
        expect(() => copyRuntimeArtifacts(owner)).toThrow('manifest must not use symbolic links');
    });

    it('generates exact dependencies from real archives without overwriting a consumer manifest', () => {
        const temporary = fixture();
        vi.stubEnv('RUNNER_TEMP', temporary);
        const artifacts = runtimeDirectory('runtime-artifacts');
        artifact(artifacts, 'core.tgz', '@signalsafe/simulator-core');
        artifact(artifacts, 'tree.tgz', '@signalsafe/tree-spec');
        writeFileSync(join(artifacts, 'release.sha256'), 'not an archive');
        prepareRuntimeConsumer();
        const file = join(temporary, 'runtime-consumer/package.json');
        expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
            name: 'simulator-runtime-consumer',
            private: true,
            type: 'module',
            dependencies: {
                '@signalsafe/simulator-core': `file:${join(artifacts, 'core.tgz')}`,
                '@signalsafe/tree-spec': `file:${join(artifacts, 'tree.tgz')}`,
            },
            overrides: {
                '@signalsafe/simulator-core': '$@signalsafe/simulator-core',
                '@signalsafe/tree-spec': '$@signalsafe/tree-spec',
            },
        });
        const original = readFileSync(file, 'utf8');
        expect(() => prepareRuntimeConsumer()).toThrow('EEXIST');
        expect(readFileSync(file, 'utf8')).toBe(original);
    });

    it('routes standalone commands through runner-owned paths and rejects directory arguments', async () => {
        const temporary = fixture();
        vi.stubEnv('RUNNER_TEMP', temporary);
        for (const script of ['copy-runtime-artifacts', 'prepare-runtime-consumer']) {
            process.argv = [process.execPath, join(root, 'scripts', script + '.mjs'), 'directory'];
            vi.resetModules();
            await expect(import(`../scripts/${script}.mjs`)).rejects.toThrow(
                'does not accept directory arguments',
            );
            process.argv.pop();
            vi.resetModules();
            await import(`../scripts/${script}.mjs`);
        }
        expect(
            JSON.parse(readFileSync(join(temporary, 'runtime-consumer/package.json'), 'utf8'))
                .dependencies,
        ).toEqual({});
        for (const script of ['copy-runtime-artifacts', 'prepare-runtime-consumer']) {
            const linkedRunner = fixture();
            vi.stubEnv('RUNNER_TEMP', linkedRunner);
            const alias = join(fixture(), script + '.mjs');
            symlinkSync(join(root, 'scripts', script + '.mjs'), alias);
            process.argv = [process.execPath, alias];
            vi.resetModules();
            await import(`../scripts/${script}.mjs`);
            expect(existsSync(join(linkedRunner, 'runtime-artifacts'))).toBe(true);
        }
        process.argv = [process.execPath];
        vi.resetModules();
        await import('../scripts/copy-runtime-artifacts.mjs');
        await import('../scripts/prepare-runtime-consumer.mjs');
    });
});
