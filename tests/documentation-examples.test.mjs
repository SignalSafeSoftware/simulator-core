import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dispatchTreeSpecChoice, treeSpecRuntimeIssues } from '@signalsafe/simulator-core/session';
vi.mock('@signalsafe/simulator-core/session', async (original) => {
    const actual = await original();
    return {
        ...actual,
        dispatchTreeSpecChoice: vi.fn(actual.dispatchTreeSpecChoice),
        treeSpecRuntimeIssues: vi.fn(actual.treeSpecRuntimeIssues),
    };
});
let output;
beforeEach(() => {
    vi.resetModules();
    output = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
});
it('executes the terminal authoring example and verifies outcome and accumulated score', async () => {
    await import('../docs/examples/basic-terminal-session.ts');
    expect(output.mock.calls).toEqual([
        ['Open the attachment?'],
        [['Open it']],
        ['compromised'],
        [{ awareness: 0, damage_containment: 0, impulse_control: 0, total: -10, verification: -2 }],
    ]);
});
it('stops the terminal example when the runtime violates its terminal contract', async () => {
    vi.mocked(dispatchTreeSpecChoice).mockReturnValueOnce({ status: 'continue' });
    await expect(import('../docs/examples/basic-terminal-session.ts')).rejects.toThrow(
        'terminal outcome',
    );
});
it('executes the branching example with authored feedback and terminal outcome', async () => {
    await import('../docs/examples/branching-feedback-session.ts');
    expect(output.mock.calls[0][0]).toEqual(expect.objectContaining({ key: 'good-check' }));
    expect(output.mock.calls[1][0]).toEqual({ layout: 'callout' });
    expect(output.mock.calls[2][0]).toBe('safe');
    expect(output.mock.calls[3][0]).toEqual(expect.objectContaining({ key: 'complete' }));
});
it('reports runtime validation issues before executing author choices', async () => {
    vi.mocked(treeSpecRuntimeIssues).mockReturnValueOnce([
        { message: 'invalid authored scenario' },
    ]);
    await expect(import('../docs/examples/branching-feedback-session.ts')).rejects.toThrow(
        'invalid authored scenario',
    );
    expect(output).not.toHaveBeenCalled();
});
it('stops branching execution on an unexpected intermediate result', async () => {
    vi.mocked(dispatchTreeSpecChoice).mockReturnValueOnce({ status: 'ended' });
    await expect(import('../docs/examples/branching-feedback-session.ts')).rejects.toThrow(
        'intermediate step',
    );
});
it('stops branching execution on an unexpected final result', async () => {
    const previous = vi.mocked(dispatchTreeSpecChoice).getMockImplementation();
    vi.mocked(dispatchTreeSpecChoice)
        .mockImplementationOnce(previous)
        .mockReturnValueOnce({ status: 'continue' });
    await expect(import('../docs/examples/branching-feedback-session.ts')).rejects.toThrow(
        'terminal step',
    );
});
