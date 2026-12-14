import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function systemTarCommand(platform = process.platform) {
    return platform === 'win32' ? String.raw`C:\Windows\System32\tar.exe` : '/usr/bin/tar';
}

export function verifyTarballContents(tgzPath, pkg) {
    const listing = execFileSync(systemTarCommand(), ['-tf', tgzPath], { encoding: 'utf8' })
        .trim()
        .split('\n')
        .filter(Boolean);

    const required = new Set(['package/package.json', 'package/README.md', 'package/LICENSE']);

    const addPackagePath = (relativePath) => {
        if (!relativePath) {
            return;
        }
        required.add(`package/${relativePath.replace(/^\.\//, '')}`);
    };

    addPackagePath(pkg.main);
    addPackagePath(pkg.types);

    for (const exportEntry of Object.values(pkg.exports || {})) {
        if (typeof exportEntry !== 'object' || exportEntry === null) {
            continue;
        }
        addPackagePath(exportEntry.import);
        addPackagePath(exportEntry.types);
    }

    for (const requiredPath of required) {
        if (!listing.includes(requiredPath)) {
            throw new Error(`smoke-package: tarball missing required path ${requiredPath}`);
        }
    }

    const forbiddenPatterns = [
        /^package\/tests\//,
        /^package\/coverage\//,
        /^package\/node_modules\//,
        /^package\/\.env/,
        /^package\/src\//,
        /^package\/scripts\//,
        /^package\/\.github\//,
        /README\.standalone\.md$/,
        /^package\/prompts\//,
        /\/PROMPT_LOG(\.|$)/,
    ];

    for (const entry of listing) {
        if (forbiddenPatterns.some((pattern) => pattern.test(entry))) {
            throw new Error(`smoke-package: tarball contains unwanted path ${entry}`);
        }
    }

    console.log(`tarball contents audit OK (${listing.length} paths)`);
}

/** Compile and execute shipped authoring examples against the installed artifact. */
export function runExampleChecks(root, consumerDir, examples) {
    const sourceDir = path.join(consumerDir, 'examples');
    fs.mkdirSync(sourceDir);
    for (const example of examples) {
        fs.copyFileSync(
            path.join(root, 'docs', 'examples', example),
            path.join(sourceDir, example),
        );
    }
    const configPath = path.join(consumerDir, 'tsconfig.examples.json');
    fs.writeFileSync(
        configPath,
        JSON.stringify(
            {
                compilerOptions: {
                    target: 'ES2022',
                    module: 'NodeNext',
                    moduleResolution: 'NodeNext',
                    strict: true,
                    skipLibCheck: true,
                    rootDir: 'examples',
                    outDir: 'examples-dist',
                },
                include: ['examples/*.ts'],
            },
            null,
            2,
        ),
    );
    execFileSync(
        process.execPath,
        [path.join(consumerDir, 'node_modules/typescript/bin/tsc'), '-p', configPath],
        { cwd: consumerDir, stdio: 'inherit' },
    );
    for (const example of examples) {
        execFileSync(
            process.execPath,
            [path.join(consumerDir, 'examples-dist', example.replace(/\.ts$/, '.js'))],
            { cwd: consumerDir, stdio: 'inherit' },
        );
    }
    console.log(`package examples OK (${examples.length})`);
}
