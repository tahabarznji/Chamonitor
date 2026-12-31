import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {activeRule, Automation, profileChanges, profiles, saveProfiles, sunTimes} from '../core.js';
import {findBus, Monitor, parseLevels} from '../monitor.js';

let checks = 0;
function equal(actual, expected) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

const settings = new Gio.Settings({schema_id: 'org.gnome.shell.extensions.chamonitor'});
const list = profiles(settings);
equal(list.map(p => p.name), ['Coding', 'Movie', 'Night']);
const night = {...list[2], input: 17};
saveProfiles(settings, [night]);
equal(profiles(settings), [night]);
equal(profileChanges(night, 'manual', false),
    {warmth: 60, brightness: 15, contrast: 45, volume: 20, input: 17});
equal(profileChanges(night, 'schedule', false), {warmth: 60, brightness: 15, contrast: 45, volume: 20});
equal(profileChanges(night, 'app', true), {warmth: 60, contrast: 45});
equal(profileChanges({brightness: 120, contrast: -1}, 'manual', false), {warmth: 0, brightness: 100});

const rules = settings.get_value('rules').deepUnpack();
const morning = new Date(2026, 5, 21, 8);
const rule = activeRule(rules, morning);
equal(rule.id, 'coding');
equal(activeRule(rules, new Date(2026, 5, 21, 7, 59)).id, 'night');
const solar = [[0, 'sunrise', 'day'], [0, 'sunset', 'night']];
const london = [51.51, -0.13];
equal(activeRule(solar, morning, null), null);
equal(activeRule(solar, morning, london).id, 'day');
equal(Math.abs(sunTimes(morning, london).sunset - 1281) <= 4, true);
equal(sunTimes(morning, [69.65, 18.96]), null);

const auto = new Automation();
const previous = {values: {brightness: 72}};
equal(auto.focus('movie', previous), {id: 'movie', source: 'app'});
equal(auto.focus('movie', {}), null);
auto.focus('night', {});
equal(auto.focus(null, {}), previous);
auto.focus('movie', previous);
equal(auto.schedule(rule), null);
equal(auto.focus(null, {}), {id: 'coding', source: 'schedule'});
equal(auto.schedule(rule), null);
equal(auto.schedule(activeRule([rules[0]], new Date(2026, 5, 22, 8))).id, 'coding');
auto.focus('movie', previous);
auto.saved = null; // Manual override
equal(auto.focus(null, {}), null);

const root = ARGV[0];
equal(findBus('HDMI-1', root), null);
GLib.file_set_contents(`${root}/card2-HDMI-A-1/status`, 'disconnected');
equal(findBus('HDMI-1', root), '14');
equal(findBus('DP-1', root), null);
equal(parseLevels('VCP 10 ERR\nVCP 12 C 5 0'), {});
const errors = [];
const monitor = new Monitor('14', key => errors.push(key), `${root}/ddcutil`);
equal(await monitor.probe(), {brightness: 15, contrast: 40});
equal(monitor.hardware, true);
const writing = monitor.write({input: 17, volume: 20, contrast: 65, brightness: 80});
monitor.write({brightness: 30});
monitor.write({brightness: 45});
await writing;
equal(errors, ['volume']);
const log = () => new TextDecoder().decode(GLib.file_get_contents(`${root}/ddcutil.log`)[1]).trim().split('\n');
equal(log(), ['--bus 14 --terse getvcp 10 12 62', '--bus 14 setvcp 10 160',
    '--bus 14 setvcp 10 90', '--bus 14 setvcp 12 65', '--bus 14 setvcp 62 20', '--bus 14 setvcp 60 17']);
await monitor.write({brightness: 0, input: 15});
equal(monitor.hardware, false);
equal(log().at(-1), '--bus 14 setvcp 10 0');
equal(errors, ['volume', 'brightness']);
const missing = new Monitor(null, null, null);
equal(await missing.probe(), {});
equal(missing.hardware, false);
print(`Passed ${checks} checks`);
