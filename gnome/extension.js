import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {activeRule, Automation, percent, profileChanges, profiles, saveProfiles} from './core.js';
import {findBus, Monitor} from './monitor.js';

const controls = {
    brightness: ['Brightness', 'display-brightness-symbolic'],
    warmth: ['Warmth', 'night-light-symbolic'],
    contrast: ['Contrast', 'preferences-color-symbolic'],
    volume: ['Volume', 'audio-volume-high-symbolic'],
};

function displays() {
    const result = [];
    for (const logical of global.backend.get_monitor_manager().get_logical_monitors()) {
        const physical = logical.get_monitors();
        // A software overlay would tint every screen in a mirrored group.
        if (physical.length !== 1 || physical[0].is_builtin())
            continue;
        const monitor = physical[0];
        result.push({
            connector: monitor.get_connector(),
            name: monitor.get_display_name(),
            geometry: Main.layoutManager.monitors[logical.get_number()],
        });
    }
    return result;
}

export default class Chamonitor extends Extension {
    enable() {
        this.settings = this.getSettings();
        this.tracker = Shell.WindowTracker.get_default();
        this.pausedUntil = 0;
        this.button = new PanelMenu.Button(0.5, 'Chamonitor');
        const icon = new St.Icon({
            gicon: new Gio.FileIcon({file: this.dir.get_child('MenuIcon@2x.png')}),
            style_class: 'system-status-icon',
        });
        // The macOS menu template is black on transparent.
        const effect = new Clutter.BrightnessContrastEffect();
        effect.set_brightness(1);
        icon.add_effect(effect);
        this.button.add_child(icon);
        Main.panel.addToStatusArea(this.uuid, this.button);
        this._buildMenu();
        this.keys = [];
        const bind = (suffix, callback) => {
            const name = `chamonitor-${suffix}`;
            Main.wm.addKeybinding(name, this.settings, Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL, callback);
            this.keys.push(name);
        };
        for (let i = 0; i < 6; i++)
            bind(i + 1, () => this._choose(this.list[i]));
        for (const [key, delta] of [['up', 10], ['down', -10]])
            bind(key, () => this._adjust('brightness', percent(this.values.brightness + delta)));

        this.settingsId = this.settings.connect('changed', (_, key) => {
            if (key === 'connector')
                this._refresh();
            else if (key === 'profiles')
                this._profiles();
            else if (key === 'apps')
                this._focus();
            else if (key === 'follow-laptop')
                this._follow();
            else
                this._tick();
        });
        this.layoutId = Main.layoutManager.connect('monitors-changed', () => {
            this._clearMonitor();
            this._later('reconnect', 1500, () => this._refresh());
        });
        this.focusId = this.tracker.connect('notify::focus-app', () =>
            this._later('focusTimer', 500, () => this._focus()));
        this.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
        this._refresh();
    }

    _later(key, delay, callback) {
        if (this[key])
            GLib.Source.remove(this[key]);
        this[key] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this[key] = 0;
            callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    _buildMenu() {
        const menu = this.button.menu;
        this.selector = new PopupMenu.PopupSubMenuMenuItem('Monitor');
        menu.addMenuItem(this.selector);
        this.status = new PopupMenu.PopupMenuItem('', {reactive: false});
        menu.addMenuItem(this.status);
        this.section = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(this.section);
        this._profiles();
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.rows = {};
        for (const [key, [name, icon]] of Object.entries(controls)) {
            const row = new PopupMenu.PopupBaseMenuItem({reactive: false});
            row.add_child(new St.Icon({icon_name: icon, style_class: 'popup-menu-icon'}));
            row.add_child(new St.Label({text: name, y_align: Clutter.ActorAlign.CENTER,
                style: 'min-width: 6em;'}));
            const slider = new Slider(0);
            slider.accessible_name = name;
            slider.set_style('min-width: 8em;');
            row.add_child(slider);
            const label = new St.Label({y_align: Clutter.ActorAlign.CENTER, style: 'min-width: 4em;'});
            row.add_child(label);
            slider.connect('notify::value', () => {
                if (!this.syncing)
                    this._adjust(key, percent(slider.value * 100));
            });
            this.rows[key] = {row, slider, label};
            menu.addMenuItem(row);
        }
        this.follow = new PopupMenu.PopupSwitchMenuItem('Match laptop brightness', false);
        this.follow.connect('toggled', (_, state) => {
            if (!this.syncing)
                this.settings.set_boolean('follow-laptop', state);
        });
        menu.addMenuItem(this.follow);
        this.pause = menu.addAction('Pause for 30 minutes', () => {
            this.pausedUntil = this.pausedUntil ? 0 : Date.now() + 30 * 60000;
            if (this.pausedUntil)
                this.monitor.clearPending();
            else
                this._resume();
            this._render();
        });
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.save = menu.addAction('Save current settings', () => {
            const profile = {id: GLib.uuid_string_random(), name: 'New profile',
                contrast: -1, volume: -1, input: -1, ...this.values};
            saveProfiles(this.settings, [...this.list, profile]);
            this.openPreferences();
        });
        menu.addAction('Refresh monitors', () => this._refresh());
        menu.addAction('Preferences…', () => this.openPreferences());
    }

    _profiles() {
        this.section.removeAll();
        this.list = profiles(this.settings);
        this.items = this.list.map(p => {
            const icon = {night: 'night-light-symbolic', coding: 'utilities-terminal-symbolic',
                movie: 'video-x-generic-symbolic'}[p.id] ?? 'video-display-symbolic';
            const item = this.section.addAction(p.name || 'Unnamed profile', () => this._choose(p), icon);
            item.setOrnament(p.id === this.active ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            return item;
        });
    }

    _clearMonitor() {
        this.ready = false;
        this.monitor?.cancel();
        this.monitor = null;
        this.overlay?.destroy();
        this.overlay = null;
        if (this.laptop)
            this.laptop.disconnect(this.laptopId);
        this.laptop = null;
        this.active = null;
        this.values = {brightness: 100, warmth: 0};
        this.automation = new Automation();
        this._render();
    }

    async _refresh() {
        this._clearMonitor();
        const found = displays();
        const choice = this.settings.get_string('connector');
        this.selector.menu.removeAll();
        const add = (label, connector) => {
            const item = this.selector.menu.addAction(label, () => this.settings.set_string('connector', connector));
            if (connector === choice)
                item.setOrnament(PopupMenu.Ornament.CHECK);
        };
        add('Automatic', '');
        for (const d of found)
            add(`${d.name} · ${d.connector}`, d.connector);
        const target = choice ? found.find(d => d.connector === choice) : found[0];
        this.selector.label.text = target ? `${target.name} · ${target.connector}` : 'Monitor';
        if (!target?.geometry) {
            this.status.label.text = choice ? `${choice} unavailable` : 'No separate external display';
            return;
        }

        this.status.label.text = 'Checking monitor…';
        const monitor = new Monitor(findBus(target.connector), key => {
            this.error = key === 'brightness' ? '' : `Could not set ${key}`;
            if (!monitor.hardware) {
                delete this.values.contrast;
                delete this.values.volume;
            } else if (key !== 'input' && !(key in monitor.pending)) {
                const previous = monitor.levels[key]?.value;
                if (previous !== undefined)
                    this.values[key] = previous;
                else
                    delete this.values[key];
            }
            this._render();
        });
        this.monitor = monitor;
        const levels = await monitor.probe();
        if (monitor.cancelled)
            return;
        const {x, y, width, height} = target.geometry;
        this.overlay = new St.Widget({x, y, width, height, reactive: false, visible: false});
        Main.uiGroup.add_child(this.overlay);
        if (monitor.hardware)
            Object.assign(this.values, levels);
        this.laptop = Main.brightnessManager.scales.find(scale =>
            scale.monitor.get_monitors().some(m => m.is_builtin()));
        if (this.laptop)
            this.laptopId = this.laptop.connect('notify::value', () => this._follow());
        this.error = '';
        this.ready = true;
        this._resume();
        this._render();
    }

    _render() {
        this.section.actor.visible = this.ready;
        this.pause.visible = this.save.visible = this.ready;
        this.follow.visible = this.ready && Boolean(this.laptop);
        this.syncing = true;
        this.follow.state = this.settings.get_boolean('follow-laptop');
        const hardware = this.monitor?.hardware;
        for (const [key, {row, slider, label}] of Object.entries(this.rows)) {
            row.visible = this.ready && (hardware || key === 'brightness' || key === 'warmth');
            slider.value = (this.values[key] ?? 0) / 100;
            label.text = key in this.values ? `${this.values[key]}%` : '—';
        }
        this.syncing = false;
        if (!this.ready)
            return;
        for (const [i, item] of this.items.entries())
            item.setOrnament(this.active === this.list[i].id ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        this.pause.label.text = this.pausedUntil ? 'Resume now' : 'Pause for 30 minutes';
        this.status.label.text = this.pausedUntil ? 'Paused' :
            this.error || (hardware ? 'Hardware controls · DDC/CI' : 'Software dimming');
        const dim = hardware ? 0 : 0.85 * (1 - this.values.brightness / 100);
        const tint = 0.32 * this.values.warmth / 100;
        // Composite a warm wash under a black shade in a single non-input actor.
        const alpha = dim + tint * (1 - dim);
        this.overlay.visible = !this.pausedUntil && alpha > 0;
        if (this.overlay.visible) {
            const fraction = tint * (1 - dim) / alpha;
            const rgb = [255, 137, 32].map(v => Math.round(v * fraction));
            this.overlay.set_style(`background-color: rgba(${rgb.join(',')},${alpha});`);
        }
    }

    _manual() {
        this.automation.saved = null;
        this.pausedUntil = 0;
    }

    _choose(profile) {
        if (!this.ready || !profile)
            return;
        this._manual();
        this._apply({id: profile.id, source: 'manual'});
    }

    _adjust(key, value) {
        if (!this.ready)
            return;
        this._manual();
        if (key === 'brightness')
            this.settings.set_boolean('follow-laptop', false);
        this.active = null;
        this._send({[key]: value});
    }

    _apply(action) {
        if (!action)
            return;
        const profile = action.values ?? this.list.find(p => p.id === action.id);
        if (!profile)
            return;
        this.active = action.id;
        const matching = this.laptop && this.settings.get_boolean('follow-laptop');
        this._send(profileChanges(profile, action.source, matching));
    }

    _send(changes) {
        this.error = '';
        if (!this.monitor.hardware) {
            delete changes.contrast;
            delete changes.volume;
            delete changes.input;
        }
        for (const key of Object.keys(controls)) {
            if (key in changes)
                this.values[key] = changes[key];
        }
        const {warmth, ...hardware} = changes;
        this.monitor.write(hardware);
        this._render();
    }

    _follow() {
        if (!this.ready || this.pausedUntil)
            return;
        if (this.laptop && this.settings.get_boolean('follow-laptop'))
            this._send({brightness: percent(this.laptop.value * 100)});
        else
            this._render();
    }

    _focus() {
        if (!this.ready || this.pausedUntil)
            return;
        const app = this.tracker.focus_app?.get_id();
        if (app === 'org.gnome.Shell.Extensions.desktop')
            return;
        const rule = this.settings.get_value('apps').deepUnpack().find(([name]) => name === app);
        const {brightness, contrast, warmth} = this.values;
        this._apply(this.automation.focus(rule?.[1] ?? null, {
            id: this.active, values: {brightness, contrast, warmth}, source: 'app',
        }));
    }

    _resume() {
        this._tick();
        this._focus();
        this._follow();
    }

    _tick() {
        if (!this.ready)
            return;
        if (this.pausedUntil) {
            if (Date.now() >= this.pausedUntil) {
                this.pausedUntil = 0;
                this._resume();
                this._render();
            }
            return;
        }
        const location = this.settings.get_boolean('use-location') &&
            this.settings.get_value('location').deepUnpack();
        const rule = this.settings.get_boolean('schedule') &&
            activeRule(this.settings.get_value('rules').deepUnpack(), new Date(), location);
        this._apply(this.automation.schedule(rule));
    }

    disable() {
        for (const key of this.keys)
            Main.wm.removeKeybinding(key);
        for (const key of ['timer', 'reconnect', 'focusTimer']) {
            if (this[key])
                GLib.Source.remove(this[key]);
            this[key] = 0;
        }
        Main.layoutManager.disconnect(this.layoutId);
        this.tracker.disconnect(this.focusId);
        this.settings.disconnect(this.settingsId);
        this._clearMonitor();
        this.button.destroy();
        this.button = this.settings = this.tracker = null;
        this.section = this.rows = this.items = this.selector = this.status = null;
        this.follow = this.pause = this.save = null;
    }
}
