import { execFileSync } from 'node:child_process';
import { readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runtimeDirectory, runtimeTarball } from './runtime-tool-paths.mjs';
import { systemTarCommand } from './smoke-package-checks.mjs';

export function prepareRuntimeConsumer() {
    const artifacts = runtimeDirectory('runtime-artifacts');
    const consumer = runtimeDirectory('runtime-consumer');
    const dependencies = Object.fromEntries(
        readdirSync(artifacts)
            .filter((file) => file.endsWith('.tgz'))
            .map((file) => {
                const tarball = runtimeTarball(artifacts, file);
                const manifest = JSON.parse(
                    execFileSync(systemTarCommand(), ['-xOf', tarball, 'package/package.json'], {
                        encoding: 'utf8',
                    }),
                );
                return [manifest.name, `file:${tarball}`];
            }),
    );
    writeFileSync(
        resolve(consumer, 'package.json'),
        JSON.stringify(
            {
                name: 'simulator-runtime-consumer',
                private: true,
                type: 'module',
                dependencies,
                overrides: Object.fromEntries(
                    Object.keys(dependencies).map((name) => [name, `$${name}`]),
                ),
            },
            null,
            2,
        ),
        { flag: 'wx' },
    );
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    if (process.argv.length !== 2)
        throw new Error('Runtime consumer preparation does not accept directory arguments.');
    prepareRuntimeConsumer();
}
