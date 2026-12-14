import { constants, copyFileSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runtimeDirectory, runtimeTarball } from './runtime-tool-paths.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));

export function copyRuntimeArtifacts(packageRoot = root) {
    const target = runtimeDirectory('runtime-artifacts');
    const manifest = resolve(realpathSync(packageRoot), 'vendor/npm/manifest.json');
    if (existsSync(manifest)) {
        const sourceDirectory = resolve(manifest, '..');
        if (
            realpathSync(sourceDirectory) !== sourceDirectory ||
            realpathSync(manifest) !== manifest
        ) {
            throw new Error('The owning artifact manifest must not use symbolic links.');
        }
        for (const file of Object.keys(JSON.parse(readFileSync(manifest, 'utf8')))) {
            if (!/^vendor\/npm\/[^/\\]+\.tgz$/.test(file)) {
                throw new Error('Runtime artifacts must be declared in vendor/npm.');
            }
            const name = basename(file);
            copyFileSync(
                runtimeTarball(sourceDirectory, name),
                resolve(target, name),
                constants.COPYFILE_EXCL,
            );
        }
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    if (process.argv.length !== 2)
        throw new Error('Runtime artifact copying does not accept directory arguments.');
    copyRuntimeArtifacts();
}
