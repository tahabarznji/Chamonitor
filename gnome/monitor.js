import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {percent} from './core.js';

const codes = {brightness: '10', contrast: '12', volume: '62', input: '60'};

// Resolve the GNOME connector each time the layout changes. DDC display
// numbers can change on hotplug, and identical connector names on two GPUs
// must never cause a command to be sent to an arbitrary screen.
export function findBus(connector, root = '/sys/class/drm') {
    const name = connector.replace(/^HDMI-(\d+)$/, 'HDMI-A-$1');
    const matches = [];
    try {
        const dir = Gio.File.new_for_path(root);
        const entries = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        for (let entry; (entry = entries.next_file(null));) {
            const path = entry.get_name();
            if (path.replace(/^card\d+-/, '') !== name)
                continue;
            const [, status] = GLib.file_get_contents(`${root}/${path}/status`);
            if (new TextDecoder().decode(status).trim() === 'connected')
                matches.push(path);
        }
        entries.close(null);
        if (matches.length === 1) {
            const link = GLib.file_read_link(`${root}/${matches[0]}/ddc`);
            return link.match(/(?:^|\/)i2c-(\d+)$/)?.[1] ?? null;
        }
    } catch {
        // A virtual output or a connector without an I²C bus can still dim.
    }
    return null;
}

export function parseLevels(output) {
    const levels = {};
    for (const [key, code] of Object.entries(codes)) {
        const match = output.match(new RegExp(`^VCP +${code} +C +(\\d+) +(\\d+)`, 'm'));
        if (key !== 'input' && match && Number(match[2]) > 0)
            levels[key] = {value: percent(100 * match[1] / match[2]), max: Number(match[2])};
    }
    return levels;
}

export class Monitor {
    constructor(bus, onFailure, tool = GLib.find_program_in_path('ddcutil')) {
        this.bus = bus;
        this.tool = tool;
        this.onFailure = onFailure;
        this.levels = {};
        this.pending = {};
        this.cancelled = false;
        this.hardware = false;
    }

    async probe() {
        if (this.tool && this.bus !== null) {
            try {
                const output = await this._run(['--terse', 'getvcp', '10', '12', '62']);
                this.levels = parseLevels(output);
                this.hardware = Boolean(this.levels.brightness);
            } catch {
                this.hardware = false;
            }
        }
        return Object.fromEntries(Object.entries(this.levels).map(([k, v]) => [k, v.value]));
    }

    _run(args) {
        const proc = Gio.Subprocess.new([this.tool, '--bus', this.bus, ...args],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        this.process = proc;
        const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8000, () => {
            proc.force_exit();
            return GLib.SOURCE_REMOVE;
        });
        return new Promise((resolve, reject) => {
            proc.communicate_utf8_async(null, null, (process, result) => {
                if (GLib.MainContext.default().find_source_by_id(timeout))
                    GLib.Source.remove(timeout);
                this.process = null;
                try {
                    const [, output] = process.communicate_utf8_finish(result);
                    // A combined query can return brightness but fail on volume.
                    if (!process.get_successful() && !args.includes('getvcp'))
                        throw new Error('DDC write failed');
                    resolve(output);
                } catch (error) {
                    reject(error);
                }
            });
        });
    }

    async write(changes) {
        if (this.cancelled || !this.hardware)
            return;
        Object.assign(this.pending, changes);
        if (this.writing)
            return;
        this.writing = true;
        // Serialize writes, coalescing slider moves. Input always goes last.
        while (!this.cancelled) {
            const key = Object.keys(codes).find(k => k in this.pending);
            if (!key)
                break;
            const value = this.pending[key];
            delete this.pending[key];
            const raw = key === 'input' ? value :
                Math.round(percent(value) * (this.levels[key]?.max ?? 100) / 100);
            try {
                await this._run(['setvcp', codes[key], String(raw)]);
                if (key !== 'input')
                    this.levels[key] = {value, max: this.levels[key]?.max ?? 100};
            } catch {
                if (this.cancelled)
                    break;
                if (key === 'brightness') {
                    this.hardware = false;
                    this.pending = {};
                }
                this.onFailure(key);
            }
        }
        this.writing = false;
    }

    clearPending() {
        this.pending = {};
    }

    cancel() {
        this.cancelled = true;
        this.clearPending();
        this.process?.force_exit();
    }
}
