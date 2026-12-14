import { migratePhoneCalls } from '../dist/phoneCalls.js';
/** Offline, non-destructive migration. Never loaded by the simulator runtime. */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const callKindLabels = [
    ['missed', 'missed'],
    ['voicemail', 'voicemail'],
    ['out', 'outgoing'],
    ['in', 'incoming'],
];

function move(object, oldKey, newKey, path, changes) {
    if (!Object.hasOwn(object, oldKey)) return;
    if (
        object[newKey] != null &&
        JSON.stringify(object[newKey]) !== JSON.stringify(object[oldKey])
    ) {
        throw new Error(`Conflicting fields at ${path}: ${oldKey} and ${newKey}; review manually.`);
    }
    object[newKey] ??= object[oldKey];
    delete object[oldKey];
    changes.push(`${path}.${oldKey} -> ${newKey}`);
}

function migrateTree(node, path, changes) {
    if (
        typeof node.start_node !== 'string' ||
        !record(node.nodes) ||
        !Array.isArray(node.transitions)
    )
        return;
    for (const [id, entry] of Object.entries(node.nodes)) {
        if (record(entry)) move(entry, 'options', 'choices', `${path}.nodes.${id}`, changes);
    }
    for (const [i, transition] of node.transitions.entries()) {
        if (record(transition) && transition.to === '__END__') {
            transition.to = 'END';
            changes.push(`${path}.transitions[${i}].to -> END`);
        }
    }
}

function migrateVoicemail(phone, path, changes) {
    if (!Object.hasOwn(phone, 'voicemail_transcript')) return;
    if (phone.voicemail != null && !record(phone.voicemail)) {
        throw new Error(`Invalid voicemail object at ${path}.phone; review manually.`);
    }
    phone.voicemail ??= {};
    const current = phone.voicemail.transcript;
    if (current != null && current !== phone.voicemail_transcript) {
        throw new Error(`Conflicting voicemail transcripts at ${path}.phone; review manually.`);
    }
    phone.voicemail.transcript ??= phone.voicemail_transcript;
    delete phone.voicemail_transcript;
    changes.push(`${path}.phone.voicemail_transcript -> voicemail.transcript`);
}

function migrateBrowserButtons(internet, path, changes) {
    if (!record(internet) || !Array.isArray(internet.pages)) return;
    for (const [i, page] of internet.pages.entries()) {
        if (!record(page) || !Array.isArray(page.buttons)) continue;
        for (const [j, button] of page.buttons.entries()) {
            if (record(button)) {
                move(
                    button,
                    'targetPageId',
                    'target_page_id',
                    `${path}.internet.pages[${i}].buttons[${j}]`,
                    changes,
                );
            }
        }
    }
}

function migrateDevice(node, path, changes) {
    if (!record(node.entry_point)) return;
    if (record(node.phone)) {
        migrateVoicemail(node.phone, path, changes);
        if (
            ['history', 'incoming_call', 'voicemail'].some((key) => Object.hasOwn(node.phone, key))
        ) {
            node.phone = migratePhoneCalls(node.phone);
            changes.push(`${path}.phone -> phone.calls`);
        }
    }
    migrateBrowserButtons(node.internet, path, changes);
}

function inferCallKind(row) {
    const label = typeof row.label === 'string' ? row.label.toLowerCase() : '';
    for (const [text, kind] of callKindLabels) {
        if (label.includes(text)) return kind;
    }
    return 'unknown';
}

function parseDuration(raw, path) {
    if (raw == null || raw === '') return null;
    if (typeof raw !== 'string' || !/^\d+:[0-5]\d$/.test(raw)) {
        throw new Error(`Unrecognized duration at ${path}; review manually.`);
    }
    const [minutes, remainder] = raw.split(':').map(Number);
    const seconds = minutes * 60 + remainder;
    if (!Number.isSafeInteger(seconds)) throw new Error(`Duration is too large at ${path}.`);
    return seconds;
}

function migrateCallHistoryRow(row, path, changes) {
    if (!record(row)) return;
    if (row.kind == null) {
        row.kind = inferCallKind(row);
        changes.push(`${path}.kind`);
    }
    if (!Object.hasOwn(row, 'duration')) return;
    const raw = typeof row.duration === 'string' ? row.duration.trim() : row.duration;
    const seconds = parseDuration(raw, path);
    if (row.durationSeconds != null && row.durationSeconds !== seconds) {
        throw new Error(`Conflicting durations at ${path}; review manually.`);
    }
    row.durationSeconds ??= seconds;
    delete row.duration;
    changes.push(`${path}.duration -> durationSeconds`);
}

function migrateSession(node, path, changes) {
    // Session snapshots have camelCase identity and view-model fields.
    if (
        !Object.hasOwn(node, 'templateId') ||
        !record(node.phone) ||
        !Array.isArray(node.phone.callHistory)
    )
        return;
    for (const [i, row] of node.phone.callHistory.entries()) {
        migrateCallHistoryRow(row, `${path}.phone.callHistory[${i}]`, changes);
    }
}

export function migrateSimulatorInput(input) {
    const value = structuredClone(input);
    const changes = [];
    function visit(node, path) {
        if (Array.isArray(node)) {
            node.forEach((item, i) => visit(item, `${path}[${i}]`));
            return;
        }
        if (!record(node)) return;
        migrateTree(node, path, changes);
        migrateDevice(node, path, changes);
        migrateSession(node, path, changes);
        for (const [key, child] of Object.entries(node)) visit(child, `${path}.${key}`);
    }
    visit(value, '$');
    return { value, changes };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [source, flag, destination, ...extra] = process.argv.slice(2);
    if (!source || (flag && flag !== '--output') || (flag && !destination) || extra.length) {
        console.error('Usage: node scripts/migrate-input-json.mjs INPUT.json [--output NEW.json]');
        process.exitCode = 2;
    } else {
        try {
            const { value, changes } = migrateSimulatorInput(
                JSON.parse(readFileSync(source, 'utf8')),
            );
            if (destination)
                writeFileSync(destination, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
            const resultDescription = destination ? '; wrote ' + destination : '; input unchanged';
            console.log(`${changes.length} migration(s)${resultDescription}.`);
            for (const change of changes) console.log(change);
            if (!destination && changes.length) process.exitCode = 1;
        } catch (error) {
            console.error(error instanceof Error ? error.message : String(error));
            process.exitCode = 2;
        }
    }
}
