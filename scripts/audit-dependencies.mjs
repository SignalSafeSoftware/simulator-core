import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';
import { URL, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parse } = require('yaml');
const semver = require('semver');
const workspaceLocator = require('../package.json').name + '@workspace:.';

// Audit every unique locked registry version, including optional packages for other
// platforms. A physical installation omits those packages and is insufficient.
export function createAuditLock(source) {
    const parsed = parse(source);
    assert.ok(parsed?.__metadata?.version >= 8, 'Expected a modern Yarn lockfile');
    const dependencies = {};
    const packages = {};
    const versions = new Set();
    for (const [selector, entry] of Object.entries(parsed)) {
        if (selector === '__metadata') continue;
        if (entry.resolution === workspaceLocator) continue;
        // Yarn's built-in compatibility patches also have a registry entry.
        const locator = entry.resolution;
        if (/^(?:typescript|fsevents)@patch:/.test(locator)) {
            const original = decodeURIComponent(locator.split('@patch:')[1].split('#')[0]);
            assert.ok(
                locator.includes('#optional!builtin<compat/') &&
                    Object.values(parsed).some((item) => item.resolution === original),
            );
            continue;
        }
        const [name, version] = locator.split('@npm:');
        assert.match(name, /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i);
        assert.equal(semver.valid(version), entry.version, 'Invalid registry version');
        assert.equal(locator, name + '@npm:' + entry.version);
        // Yarn omits archive checksums for conditional platform packages. Audit their identities too.
        if (!entry.conditions) assert.match(entry.checksum, /^[a-z0-9]+\/[a-f0-9]{128}$/);
        const packageName = name.slice(name.lastIndexOf('/') + 1);
        const identity = `${name}@${entry.version}`;
        if (versions.has(identity)) continue;
        versions.add(identity);
        const alias = `locked-${versions.size}`;
        dependencies[alias] = `npm:${identity}`;
        packages[`node_modules/${alias}`] = {
            name,
            version: entry.version,
            resolved: `https://registry.npmjs.org/${name}/-/${packageName}-${entry.version}.tgz`,
        };
    }
    assert.ok(versions.size > 0, 'An empty dependency inventory is not a successful audit');
    return {
        manifest: {
            name: 'complete-yarn-lock-audit',
            version: '0.0.0',
            private: true,
            dependencies,
        },
        lock: {
            name: 'complete-yarn-lock-audit',
            version: '0.0.0',
            lockfileVersion: 3,
            packages: {
                '': { name: 'complete-yarn-lock-audit', version: '0.0.0', dependencies },
                ...packages,
            },
        },
    };
}

export function auditDependencies(npmCli = process.env.npm_execpath) {
    assert.ok(npmCli && basename(npmCli) === 'npm-cli.js', 'Run with npm run audit:dependencies');
    const inventory = createAuditLock(
        readFileSync(new URL('../yarn.lock', import.meta.url), 'utf8'),
    );
    const directory = mkdtempSync(join(tmpdir(), 'complete-yarn-lock-audit-'));
    try {
        writeFileSync(join(directory, 'package.json'), JSON.stringify(inventory.manifest));
        writeFileSync(join(directory, 'package-lock.json'), JSON.stringify(inventory.lock));
        const result = spawnSync(
            process.execPath,
            [
                npmCli,
                'audit',
                '--package-lock-only',
                '--audit-level=info',
                '--include=dev',
                '--include=optional',
                '--include=peer',
                '--json',
            ],
            { cwd: directory, stdio: 'inherit' },
        );
        if (result.error) throw result.error;
        assert.equal(result.signal, null, 'The advisory scan must complete');
        assert.equal(typeof result.status, 'number');
        return result.status;
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    process.exitCode = auditDependencies();
}
