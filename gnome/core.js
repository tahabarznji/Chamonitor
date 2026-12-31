import GLib from 'gi://GLib';

const fields = ['id', 'name', 'brightness', 'warmth', 'contrast', 'volume', 'input'];

export function profiles(settings) {
    return settings.get_value('profiles').deepUnpack().map(row =>
        Object.fromEntries(fields.map((key, i) => [key, row[i]])));
}

export function saveProfiles(settings, list) {
    settings.set_value('profiles', new GLib.Variant('a(ssiiiii)',
        list.map(profile => fields.map(key => profile[key]))));
}

export const percent = value => Math.min(100, Math.max(0, Math.round(value)));

export function profileChanges(profile, source, followLaptop) {
    const changes = {warmth: percent(profile.warmth ?? 0)};
    for (const key of ['brightness', 'contrast', 'volume']) {
        if (key === 'brightness' && followLaptop || key === 'volume' && source === 'app')
            continue;
        if (profile[key] >= 0 && profile[key] != null)
            changes[key] = percent(profile[key]);
    }
    if (source === 'manual' && [15, 16, 17, 18, 27].includes(profile.input))
        changes.input = profile.input;
    return changes;
}

// Same NOAA approximation and local minute convention as MonitorCore/Sun.swift.
export function sunTimes(date, [latitude, longitude]) {
    const {PI, sin, cos, tan, acos, round} = Math;
    const year = date.getFullYear();
    const day = (Date.UTC(year, date.getMonth(), date.getDate()) - Date.UTC(year, 0, 0)) / 86400000;
    const g = 2 * PI / 365 * (day - 0.5);
    const equation = 229.18 * (0.000075 + 0.001868 * cos(g) - 0.032077 * sin(g)
        - 0.014615 * cos(2 * g) - 0.040849 * sin(2 * g));
    const tilt = 0.006918 - 0.399912 * cos(g) + 0.070257 * sin(g) - 0.006758 * cos(2 * g)
        + 0.000907 * sin(2 * g) - 0.002697 * cos(3 * g) + 0.00148 * sin(3 * g);
    const lat = latitude * PI / 180;
    const c = cos(90.833 * PI / 180) / (cos(lat) * cos(tilt)) - tan(lat) * tan(tilt);
    if (Math.abs(c) > 1)
        return null;
    const half = acos(c) * 720 / PI;
    const noon = 720 - 4 * longitude - equation - date.getTimezoneOffset();
    const wrap = m => (round(m) % 1440 + 1440) % 1440;
    return {sunrise: wrap(noon - half), sunset: wrap(noon + half)};
}

export function activeRule(rules, now, location) {
    // Identify the occurrence, so even a single daily rule runs again tomorrow.
    for (const offset of [0, 1]) {
        const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset, 12);
        const sun = location && sunTimes(date, location);
        const limit = offset ? 1439 : now.getHours() * 60 + now.getMinutes();
        let latest = null;
        for (const [minute, event, id] of rules) {
            const start = event ? sun?.[event] : minute;
            if (start >= (latest?.start ?? 0) && start <= limit)
                latest = {start, id, key: [date.toDateString(), start, id].join('/')};
        }
        if (latest)
            return latest;
    }
    return null;
}

// A manual choice releases the saved settings, but won't retrigger the same
// app rule until focus leaves and returns.
export class Automation {
    app = null;
    saved = null;
    lastRule = null;

    focus(id, current) {
        if (id === this.app)
            return null;
        this.app = id;
        if (id) {
            this.saved ??= current;
            return {id, source: 'app'};
        }
        const restore = this.saved;
        this.saved = null;
        return restore;
    }

    schedule(rule) {
        if (!rule) {
            this.lastRule = null;
            return null;
        }
        if (rule.key === this.lastRule)
            return null;
        this.lastRule = rule.key;
        const action = {id: rule.id, source: 'schedule'};
        if (!this.saved)
            return action;
        this.saved = action;
        return null;
    }
}
