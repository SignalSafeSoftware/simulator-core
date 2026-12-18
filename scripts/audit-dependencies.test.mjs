import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { auditDependencies, createAuditLock } from './audit-dependencies.mjs';

const entry = (name, version, range = version) =>
    `"${name}@${range}":\n  version: "${version}"\n  resolution: "${name}@npm:${version}"\n  checksum: 10c0/${'a'.repeat(128)}\n`;
const header = '__metadata:\n  version: 10\n';

test('every distinct locked version, including non-host platform packages, is audited', () => {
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
        ].join('\n');
    const { manifest, lock } = createAuditLock(source);
    assert.deepEqual(Object.values(manifest.dependencies), [
        'npm:picomatch@4.0.7',
        'npm:picomatch@3.0.1',
        'npm:@typescript/typescript-win32-x64@7.0.2',
        'npm:@typescript/typescript-linux-x64@7.0.2',
    ]);
    assert.equal(lock.lockfileVersion, 3);
    assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies);
    assert.equal(Object.keys(lock.packages).length, 5);
    assert.equal(lock.packages['node_modules/locked-1'].name, 'picomatch');
});

test('unparseable, empty, untrusted and mismatched package identities fail closed', () => {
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
        assert.throws(() => createAuditLock(source));
    }
});

test('npm aliases preserve the actual advisory package identity', () => {
    const source =
        header +
        entry('picomatch', '4.0.7').replace('picomatch@4.0.7', 'discovery@npm:picomatch@4.0.7');
    assert.deepEqual(Object.values(createAuditLock(source).manifest.dependencies), [
        'npm:picomatch@4.0.7',
    ]);
});

test('all-severity audit preserves scanner failures and includes every scope', () => {
    const directory = mkdtempSync(join(tmpdir(), 'simulator-audit-gate-test-'));
    try {
        const cli = join(directory, 'npm-cli.js');
        writeFileSync(
            cli,
            `const assert = require('node:assert/strict');\n` +
                `assert.deepEqual(process.argv.slice(2), ['audit','--package-lock-only','--audit-level=info','--include=dev','--include=optional','--include=peer','--json']);\n` +
                `const lock = require(process.cwd() + '/package-lock.json');\n` +
                `assert.ok(Object.values(lock.packages).some(p => p.name === '@typescript/typescript-win32-x64'));\n` +
                `process.exit(7);\n`,
        );
        assert.equal(auditDependencies(cli), 7);
        writeFileSync(cli, 'process.exit(0);\n');
        assert.equal(auditDependencies(cli), 0);
        assert.throws(() => auditDependencies(join(directory, 'not-npm.js')));
        assert.equal(auditDependencies(join(directory, 'missing', 'npm-cli.js')), 1);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
