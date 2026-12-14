import { test } from 'vitest';
import assert from 'node:assert/strict';
import { migrateSimulatorInput } from './migrate-input-json.mjs';

test('migrates exported tree, device and session data without mutating the original', () => {
    const input = {
        tree: {
            start_node: 'a',
            nodes: { a: { options: [{ id: 'go', label: 'Go' }] } },
            transitions: [{ from: ['a', 'go'], to: '__END__' }],
        },
        simulator: {
            entry_point: { app: 'phone', screen: 'voicemail' },
            phone: { voicemail_transcript: 'Keep me' },
            internet: { pages: [{ buttons: [{ targetPageId: 'Next' }] }] },
        },
        session: {
            templateId: 1,
            phone: {
                callHistory: [
                    { id: 'a', label: 'Missed' },
                    { id: 'b', kind: 'outgoing', label: 'Missed' },
                ],
            },
        },
        unrelated: { options: ['Keep'], targetPageId: 'Keep' },
    };
    const before = structuredClone(input);
    const result = migrateSimulatorInput(input);
    assert.deepEqual(input, before);
    assert.equal(result.changes.length, 6);
    assert.equal(result.value.tree.transitions[0].to, 'END');
    assert.deepEqual(result.value.tree.nodes.a.choices, input.tree.nodes.a.options);
    assert.deepEqual(result.value.simulator.phone, {
        calls: [
            {
                id: 'voicemail',
                type: 'voicemail',
                name: undefined,
                number: undefined,
                timestamp: undefined,
                transcript: 'Keep me',
            },
        ],
    });
    assert.equal(result.value.simulator.internet.pages[0].buttons[0].target_page_id, 'Next');
    assert.equal(result.value.session.phone.callHistory[0].kind, 'missed');
    assert.equal(result.value.session.phone.callHistory[1].kind, 'outgoing');
    assert.deepEqual(result.value.unrelated, input.unrelated);
    assert.deepEqual(migrateSimulatorInput(result.value).changes, []);
});

test('refuses conflicting data instead of dropping it', () => {
    assert.throws(
        () =>
            migrateSimulatorInput({
                start_node: 'a',
                nodes: { a: { options: [1], choices: [2] } },
                transitions: [],
            }),
        /Conflicting/,
    );
    assert.throws(
        () =>
            migrateSimulatorInput({
                entry_point: {},
                phone: { voicemail: { transcript: 'New' }, voicemail_transcript: 'Old' },
            }),
        /Conflicting/,
    );
    assert.throws(
        () =>
            migrateSimulatorInput({
                entry_point: {},
                internet: { pages: [{ buttons: [{ targetPageId: 'A', target_page_id: 'B' }] }] },
            }),
        /Conflicting/,
    );
});

test('migrates durations without guessing invalid values and marks unknown directions explicitly', () => {
    const result = migrateSimulatorInput({
        templateId: 1,
        phone: {
            callHistory: [
                { id: 'a', duration: '1:05', label: 'Imported' },
                { id: 'b', kind: 'incoming', duration: ' ' },
            ],
        },
    });
    assert.deepEqual(result.value.phone.callHistory, [
        { id: 'a', durationSeconds: 65, kind: 'unknown', label: 'Imported' },
        { id: 'b', kind: 'incoming', durationSeconds: null },
    ]);
    assert.deepEqual(migrateSimulatorInput(result.value).changes, []);
    assert.throws(
        () =>
            migrateSimulatorInput({
                templateId: 1,
                phone: { callHistory: [{ duration: 'forever' }] },
            }),
        /Unrecognized/,
    );
    assert.throws(
        () =>
            migrateSimulatorInput({
                templateId: 1,
                phone: { callHistory: [{ duration: '0:20', durationSeconds: 40 }] },
            }),
        /Conflicting/,
    );
});

test('handles incomplete imported rows and validates migration boundaries', () => {
    const result = migrateSimulatorInput({
        templateId: 1,
        phone: {
            callHistory: [
                null,
                { label: 'Voicemail' },
                { label: 'Outgoing' },
                { label: 'Incoming' },
                {},
                { duration: null },
            ],
        },
    });
    assert.deepEqual(
        result.value.phone.callHistory.map((row) => row?.kind),
        [undefined, 'voicemail', 'outgoing', 'incoming', 'unknown', 'unknown'],
    );
    assert.throws(
        () =>
            migrateSimulatorInput({
                entry_point: {},
                phone: { voicemail: 'invalid', voicemail_transcript: 'text' },
            }),
        /Invalid voicemail/,
    );
    assert.throws(
        () =>
            migrateSimulatorInput({
                templateId: 1,
                phone: { callHistory: [{ duration: '99999999999999999999999:00' }] },
            }),
        /too large/,
    );
});

test('preserves array traversal, call-label precedence and matching durations', () => {
    const input = [
        {
            templateId: 1,
            phone: {
                callHistory: [
                    {
                        label: 'Incoming outgoing voicemail MISSED',
                        duration: ' 1:05 ',
                        durationSeconds: 65,
                    },
                    { label: 'Incoming outgoing voicemail' },
                    { label: 'Incoming outgoing' },
                    { label: 'Incoming' },
                    { label: 4, kind: 'saved' },
                ],
            },
        },
    ];
    const before = structuredClone(input);
    const result = migrateSimulatorInput(input);
    assert.deepEqual(input, before);
    assert.deepEqual(
        result.value[0].phone.callHistory.map((row) => row.kind),
        ['missed', 'voicemail', 'outgoing', 'incoming', 'saved'],
    );
    assert.equal(result.value[0].phone.callHistory[0].durationSeconds, 65);
    assert.deepEqual(result.changes, [
        '$[0].phone.callHistory[0].kind',
        '$[0].phone.callHistory[0].duration -> durationSeconds',
        '$[0].phone.callHistory[1].kind',
        '$[0].phone.callHistory[2].kind',
        '$[0].phone.callHistory[3].kind',
    ]);
    assert.deepEqual(migrateSimulatorInput(result.value).changes, []);
});

test('preserves incomplete tree/device structures and non-object imported values', () => {
    const incomplete = [
        { start_node: 'a', nodes: null, transitions: [] },
        { start_node: 'a', nodes: {}, transitions: null },
        { start_node: 'a', nodes: { a: null }, transitions: [null, { to: 'other' }] },
        { entry_point: {}, internet: { pages: [null, { buttons: null }, { buttons: [null] }] } },
        { entry_point: {}, internet: { pages: null } },
        { templateId: 1, phone: null },
        { templateId: 1, phone: { callHistory: null } },
    ];
    const result = migrateSimulatorInput(incomplete);
    assert.deepEqual(result, { value: incomplete, changes: [] });
    const matchingFields = {
        start_node: 'a',
        nodes: { a: { options: [], choices: [] } },
        transitions: [],
        device: {
            entry_point: {},
            phone: { voicemail_transcript: 'same', voicemail: { transcript: 'same' } },
        },
    };
    const migrated = migrateSimulatorInput(matchingFields);
    assert.deepEqual(migrated.value.nodes.a, { choices: [] });
    assert.deepEqual(migrated.value.device.phone, {
        calls: [
            {
                id: 'voicemail',
                type: 'voicemail',
                name: undefined,
                number: undefined,
                timestamp: undefined,
                transcript: 'same',
            },
        ],
    });
});
