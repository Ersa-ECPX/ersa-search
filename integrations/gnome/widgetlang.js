// The language desktop widgets are written in: a title and a column of blocks.
// Only layout and data can be said; colour, type and spacing belong to the Ersa
// design, so anything written in it looks like it belongs. Nothing is executed.
//
//   {"title": "Year", "accent": false, "blocks": [
//     {"figure": "{year}%"}, {"caption": "of {yyyy} gone"}, {"progress": "year"}]}

const TEXTS = ['figure', 'text', 'caption'];
const MOST = 6;

function short(value, length) {
    return typeof value === 'string' ? value.slice(0, length) : '';
}

// A clean copy of what was written, or an error that says what is wrong.
export function parse(source) {
    const title = short(source?.title, 40).trim();
    if (!title)
        throw new Error('A widget needs a title.');
    if (!Array.isArray(source.blocks) || !source.blocks.length)
        throw new Error('A widget needs at least one block.');
    const blocks = source.blocks.slice(0, MOST).map(block => {
        const [kind, value] = Object.entries(block ?? {})[0] ?? [];
        if (TEXTS.includes(kind))
            return {[kind]: short(value, 160)};
        if (kind === 'list' && Array.isArray(value))
            return {list: value.slice(0, 5).map(item => short(item, 40)).filter(item => item)};
        if (kind === 'progress' && (value === 'year' || value === 'day' || typeof value === 'number'))
            return {progress: value};
        throw new Error(`There is no “${kind}” block.`);
    });
    return {title, accent: source.accent === true, blocks};
}

// The simple widgets Ersa makes, said in the language.
export function fromKind(spec) {
    const blocks = {
        countdown: () => [{figure: `{days:${spec.date}}`}, {caption: `{until:${spec.date}}`}],
        clock: () => [{figure: `{time:${spec.timezone}}`}, {caption: `{weekday:${spec.timezone}} · ${
            String(spec.timezone).split('/').pop().replace(/_/g, ' ')}`}],
        list: () => [{list: spec.items}],
        note: () => [{text: spec.text || spec.title}],
    }[spec.kind];
    return blocks ? {title: spec.title, blocks: blocks()} : spec;
}

// How far through the year or the day we are, from 0 to 1.
export function fraction(value, now = new Date()) {
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (value === 'day')
        return (now - midnight) / 86400000;
    if (value === 'year') {
        const start = new Date(now.getFullYear(), 0, 1);
        return (now - start) / (new Date(now.getFullYear() + 1, 0, 1) - start);
    }
    return Math.max(0, Math.min(1, value));
}

function parts(now, timeZone, options) {
    try {
        return new Intl.DateTimeFormat('en-GB', {...options, timeZone}).format(now);
    } catch {
        return '?';
    }
}

// Fills in {time}, {time:Asia/Tokyo}, {weekday}, {date}, {yyyy}, {year}, {day},
// {days:2027-02-14}, {until:2027-02-14}, {battery} and {phone}.
export function expand(text, data = {}, now = new Date()) {
    return text.replace(/\{(\w+)(?::([^}]*))?\}/g, (whole, name, argument) => {
        const zone = argument || undefined;
        const [year, month, day] = (argument ?? '').split('-').map(Number);
        const target = new Date(year, month - 1, day);
        const left = Math.round((target - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
        return {
            time: () => parts(now, zone, {hour: '2-digit', minute: '2-digit'}),
            weekday: () => parts(now, zone, {weekday: 'long'}),
            date: () => parts(now, zone, {day: 'numeric', month: 'long'}),
            yyyy: () => `${now.getFullYear()}`,
            year: () => `${Math.floor(fraction('year', now) * 100)}`,
            day: () => `${Math.floor(fraction('day', now) * 100)}`,
            days: () => Number.isNaN(left) ? '?' : `${Math.abs(left)}`,
            until: () => Number.isNaN(left) ? '?' : `${Math.abs(left) === 1 ? 'day' : 'days'} ${
                left < 0 ? 'since' : 'until'} ${parts(target, undefined, {day: 'numeric', month: 'long'})}`,
            battery: () => data.battery ?? '–',
            phone: () => data.phone ?? '–',
        }[name]?.() ?? whole;
    });
}
