import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

/** Runtime cohorts only write into the two directories owned by their CI runner. */
export function runtimeDirectory(name) {
    if (!['runtime-artifacts', 'runtime-consumer'].includes(name)) {
        throw new Error('Unknown runtime cohort directory.');
    }
    const temporary = process.env.RUNNER_TEMP;
    if (!temporary || !isAbsolute(temporary)) {
        throw new Error('Runtime cohorts require an absolute RUNNER_TEMP directory.');
    }
    const directory = join(realpathSync(temporary), name);
    mkdirSync(directory, { recursive: true });
    if (!lstatSync(directory).isDirectory()) {
        throw new Error('Runtime cohort directories must not be symbolic links.');
    }
    return directory;
}

/** Only normal, non-linked tarballs in the already validated directory are inputs. */
export function runtimeTarball(directory, filename) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.tgz$/.test(filename)) {
        throw new Error('Expected a single runtime tarball filename.');
    }
    if (realpathSync(directory) !== directory) {
        throw new Error('Runtime artifact directories must not use symbolic links.');
    }
    const file = join(directory, filename);
    if (!lstatSync(file).isFile()) {
        throw new Error('Runtime artifacts must be regular files without symbolic links.');
    }
    return file;
}
