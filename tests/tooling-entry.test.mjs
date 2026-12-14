import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { runSmokePackage } from '../scripts/smoke-package-lib.mjs';
vi.mock('../scripts/smoke-package-lib.mjs', () => ({ runSmokePackage: vi.fn() }));
vi.mock('node:fs', async (original) => ({
    ...(await original()),
    readFileSync: vi.fn((await original()).readFileSync),
}));
afterEach(() => {
    vi.restoreAllMocks();
});
it('requests actual public runtime, declaration and shipped example probes', async () => {
    await import('../scripts/smoke-package.mjs');
    const config = vi.mocked(runSmokePackage).mock.calls[0][0];
    expect(config.examples).toEqual(['basic-terminal-session.ts', 'branching-feedback-session.ts']);
    expect(config.runtimeChecks.find((check) => check.subpath === './session').exports).toEqual([
        'createInitialTreeSpecSession',
        'serializeTreeSpecSession',
        'restoreTreeSpecSession',
    ]);
    expect(config.runtimeChecks.find((check) => check.subpath === './errors').exports).toEqual([
        'TreeSpecRuntimeError',
    ]);
    expect(config.runtimeChecks.find((check) => check.subpath === './wire').exports).toEqual([
        'parseTreeSpecRuntime',
    ]);
    expect(config.runtimeChecks.find((check) => check.subpath === './apps/mail').exports).toEqual(
        [],
    );
    expect(config.typecheckSubpaths).not.toContain('./package.json');
    vi.mocked(readFileSync).mockReturnValueOnce(
        JSON.stringify({ exports: { '.': {}, './package.json': {}, './session': {} } }),
    );
    vi.resetModules();
    await import('../scripts/smoke-package.mjs');
    expect(runSmokePackage).toHaveBeenLastCalledWith(
        expect.objectContaining({ typecheckSubpaths: ['./session'] }),
    );
});
