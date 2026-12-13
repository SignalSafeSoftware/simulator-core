import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';
import { URL, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const lockfile = require('@yarnpkg/lockfile');
const semver = require('semver');

// Audit every unique locked registry version, including optional packages for other
// platforms. A physical installation omits those packages and is insufficient.
export function createAuditLock(source) {
    const parsed = lockfile.parse(source);
    assert.equal(parsed.type, 'success', 'The complete Yarn lock must parse successfully');
    const dependencies = {};
    const packages = {};
    const versions = new Set();
    for (const [selector, entry] of Object.entries(parsed.object)) {
        const descriptor = selector.includes('@npm:')
            ? selector.slice(selector.indexOf('@npm:') + '@npm:'.length)
            : selector;
        const name = descriptor.slice(0, descriptor.lastIndexOf('@'));
        assert.match(name, /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i);
        assert.equal(typeof entry.version, 'string');
        assert.equal(
            semver.valid(entry.version),
            entry.version,
            'Every locked version must be valid semver',
        );
        assert.equal(typeof entry.integrity, 'string');
        const resolved = new URL(entry.resolved);
        assert.ok(
            ['registry.npmjs.org', 'registry.yarnpkg.com'].includes(resolved.hostname),
            'Non-registry dependencies require their own explicit audit',
        );
        assert.equal(resolved.protocol, 'https:');
        const packageName = name.slice(name.lastIndexOf('/') + 1);
        assert.equal(
            decodeURIComponent(resolved.pathname),
            `/${name}/-/${packageName}-${entry.version}.tgz`,
            'Canonical registry tarball identity must match the declared package and version',
        );
        const identity = `${name}@${entry.version}`;
        if (versions.has(identity)) continue;
        versions.add(identity);
        const alias = `locked-${versions.size}`;
        dependencies[alias] = `npm:${identity}`;
        packages[`node_modules/${alias}`] = {
            name,
            version: entry.version,
            resolved: entry.resolved,
            integrity: entry.integrity,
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
