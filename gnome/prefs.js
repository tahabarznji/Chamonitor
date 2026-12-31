import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {profiles, saveProfiles} from './core.js';

function button(icon, tooltip, action) {
    const widget = new Gtk.Button({icon_name: icon, tooltip_text: tooltip,
        valign: Gtk.Align.CENTER, css_classes: ['flat']});
    widget.connect('clicked', action);
    return widget;
}

function spin(title, min, max, value, changed, digits = 0) {
    const row = Adw.SpinRow.new_with_range(min, max, 10 ** -digits);
    row.title = title;
    row.digits = digits;
    row.value = value;
    row.connect('notify::value', () => changed(row.value));
    return row;
}

function combo(title, choices, value, changed) {
    const row = new Adw.ComboRow({
        title, use_markup: false,
        model: Gtk.StringList.new(choices.map(([, label]) => label)),
        selected: Math.max(0, choices.findIndex(([key]) => key === value)),
        enable_search: choices.length > 10,
    });
    row.connect('notify::selected', () => changed(choices[row.selected][0]));
    return row;
}

export default class Preferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this.settings = this.getSettings();
        this.page = new Adw.PreferencesPage({title: 'Profiles', icon_name: 'video-display-symbolic'});
        this.automation = new Adw.PreferencesPage({title: 'Automation', icon_name: 'alarm-symbolic'});
        window.add(this.page);
        window.add(this.automation);
        this.apps = Gio.AppInfo.get_all().filter(app => app.should_show() && app.get_id())
            .map(app => [app.get_id(), app.get_display_name()]).sort((a, b) => a[1].localeCompare(b[1]));
        this._buildProfiles();
        this._buildRules();
        this._location();
        // A profile can also be saved from the panel while this window is open.
        const id = this.settings.connect('changed::profiles', () => {
            if (this.saving)
                return;
            this._buildProfiles();
            this._buildRules();
        });
        window.connect('close-request', () => {
            this.settings.disconnect(id);
            return false;
        });
    }

    _buildProfiles() {
        if (this.group)
            this.page.remove(this.group);
        const group = new Adw.PreferencesGroup({
            title: 'Monitor profiles',
            description: 'Set a level to −1 to leave it unchanged. Only manual choices switch inputs. ' +
                'Use Ctrl + Alt + Super with 1–6 for profiles or ↑ and ↓ for brightness.',
        });
        this.group = group;
        this.page.add(group);
        this.list = profiles(this.settings);
        const save = () => {
            this.saving = true;
            saveProfiles(this.settings, this.list);
            this.saving = false;
        };
        group.header_suffix = button('list-add-symbolic', 'Add profile', () => {
            saveProfiles(this.settings, [...this.list, {id: GLib.uuid_string_random(),
                name: 'New profile', brightness: 50, warmth: 0, contrast: -1, volume: -1, input: -1}]);
        });
        this.list.forEach((p, index) => {
            const expander = new Adw.ExpanderRow({title: p.name, use_markup: false});
            group.add(expander);
            const name = new Adw.EntryRow({title: 'Name', text: p.name});
            name.connect('changed', () => {
                p.name = name.text;
                expander.title = p.name || 'Unnamed profile';
                save();
                this._buildRules();
            });
            expander.add_row(name);
            for (const key of ['brightness', 'warmth', 'contrast', 'volume']) {
                expander.add_row(spin(key[0].toUpperCase() + key.slice(1), key === 'warmth' ? 0 : -1,
                    100, p[key], value => {
                        p[key] = value;
                        save();
                    }));
            }
            expander.add_row(combo('Input', [[-1, 'Leave unchanged'], [17, 'HDMI 1'], [18, 'HDMI 2'],
                [15, 'DisplayPort 1'], [16, 'DisplayPort 2'], [27, 'USB-C']], p.input, value => {
                p.input = value;
                save();
            }));
            const actions = new Adw.ActionRow({title: 'Profile order'});
            const move = to => {
                this.list.splice(index, 1);
                this.list.splice(to, 0, p);
                saveProfiles(this.settings, this.list);
            };
            if (index > 0)
                actions.add_suffix(button('go-up-symbolic', 'Move up', () => move(index - 1)));
            if (index < this.list.length - 1)
                actions.add_suffix(button('go-down-symbolic', 'Move down', () => move(index + 1)));
            if (this.list.length > 1) {
                actions.add_suffix(button('user-trash-symbolic', 'Delete profile and its rules', () => {
                    for (const key of ['apps', 'rules']) {
                        const value = this.settings.get_value(key);
                        const remaining = value.deepUnpack().filter(row => row.at(-1) !== p.id);
                        this.settings.set_value(key, new GLib.Variant(value.get_type_string(), remaining));
                    }
                    saveProfiles(this.settings, this.list.filter(item => item !== p));
                }));
            }
            expander.add_row(actions);
        });
    }

    _buildRules() {
        if (this.rulesGroup)
            this.automation.remove(this.rulesGroup);
        const group = new Adw.PreferencesGroup({title: 'Automatic changes',
            description: 'App profiles restore the previous picture when focus leaves. They never change volume or input.'});
        this.rulesGroup = group;
        this.automation.add(group);
        const schedule = new Adw.SwitchRow({title: 'Use schedule'});
        this.settings.bind('schedule', schedule, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(schedule);
        const choices = this.list.map(p => [p.id, p.name || 'Unnamed profile']);
        for (const key of ['rules', 'apps']) {
            const timed = key === 'rules';
            const variant = this.settings.get_value(key);
            const rules = variant.deepUnpack();
            const save = () => this.settings.set_value(key, new GLib.Variant(variant.get_type_string(), rules));
            for (const rule of rules) {
                const row = new Adw.ExpanderRow({use_markup: false});
                const update = () => {
                    if (timed) {
                        const parts = [Math.floor(rule[0] / 60), rule[0] % 60];
                        row.title = rule[1] || parts.map(n => String(n).padStart(2, '0')).join(':');
                    } else {
                        row.title = this.apps.find(([id]) => id === rule[0])?.[1] ?? rule[0];
                    }
                    row.subtitle = this.list.find(p => p.id === rule.at(-1))?.name ?? '';
                };
                const change = (index, value) => {
                    rule[index] = value;
                    save();
                    update();
                };
                update();
                if (timed) {
                    const hour = spin('Hour', 0, 23, Math.floor(rule[0] / 60), h => change(0, 60 * h + rule[0] % 60));
                    const minute = spin('Minute', 0, 59, rule[0] % 60, m => change(0, rule[0] - rule[0] % 60 + m));
                    hour.visible = minute.visible = !rule[1];
                    row.add_row(combo('Start', [['', 'Time'], ['sunrise', 'Sunrise'], ['sunset', 'Sunset']],
                        rule[1], event => {
                            hour.visible = minute.visible = !event;
                            change(1, event);
                        }));
                    row.add_row(hour);
                    row.add_row(minute);
                }
                row.add_row(combo('Profile', choices, rule.at(-1), id => change(rule.length - 1, id)));
                row.add_suffix(button('user-trash-symbolic', 'Delete rule', () => {
                    rules.splice(rules.indexOf(rule), 1);
                    save();
                    this._buildRules();
                }));
                group.add(row);
            }
            const add = rule => {
                rules.push(rule);
                save();
                this._buildRules();
            };
            if (!choices.length)
                continue;
            if (timed) {
                const action = new Adw.ButtonRow({title: 'Add scheduled change'});
                action.connect('activated', () => add([720, '', choices[0][0]]));
                group.add(action);
            } else {
                const available = this.apps.filter(([id]) => !rules.some(rule => rule[0] === id));
                group.add(combo('Add app rule', [['', 'Choose application…'], ...available], '', id => {
                    if (id)
                        add([id, choices[0][0]]);
                }));
            }
        }
    }

    _location() {
        const group = new Adw.PreferencesGroup({title: 'Sunrise and sunset',
            description: 'Enter coordinates for your current time zone. Solar rules are skipped until enabled.'});
        this.automation.add(group);
        const toggle = new Adw.SwitchRow({title: 'Use coordinates'});
        this.settings.bind('use-location', toggle, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(toggle);
        const coords = this.settings.get_value('location').deepUnpack();
        ['Latitude', 'Longitude'].forEach((label, i) => {
            const limit = i ? 180 : 90;
            group.add(spin(label, -limit, limit, coords[i], n => {
                coords[i] = n;
                this.settings.set_value('location', new GLib.Variant('(dd)', coords));
            }, 2));
        });
    }
}
