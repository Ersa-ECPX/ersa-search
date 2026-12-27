// Countdowns are worked out here: a small model cannot be trusted with dates.
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
    'october', 'november', 'december'];
const DAYS = [[/christmas|xmas/, 12, 25], [/valentine/, 2, 14], [/new year/, 1, 1], [/halloween/, 10, 31]];

// A countdown for "days until 5 March" or "countdown to Christmas", or null
// when the request names no date.
export function countdown(wish, today = new Date()) {
    const text = wish.toLowerCase();
    if (!/count ?down|days? (un)?til|days? to\b|how long/.test(text))
        return null;
    let month, day, year, title;
    const named = DAYS.find(([pattern]) => pattern.test(text));
    const months = MONTHS.map(name => `${name.slice(0, 3)}(?:${name.slice(3)})?`).join('|');
    const before = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${months})\\b(?: (\\d{4}))?`));
    const after = text.match(new RegExp(`\\b(${months}) (\\d{1,2})(?:st|nd|rd|th)?\\b(?:,? (\\d{4}))?`));
    const iso = text.match(/\b(\d{4})-(\d\d)-(\d\d)\b/);
    const index = name => MONTHS.findIndex(full => full.startsWith(name.slice(0, 3))) + 1;
    if (iso) {
        [year, month, day] = iso.slice(1).map(Number);
    } else if (before) {
        [day, month, year] = [Number(before[1]), index(before[2]), Number(before[3]) || null];
    } else if (after) {
        [month, day, year] = [index(after[1]), Number(after[2]), Number(after[3]) || null];
    } else if (named) {
        [, month, day] = named;
    } else {
        return null;
    }
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    // With no year said, the next time the day comes round.
    year ||= new Date(start.getFullYear(), month - 1, day) < start ? start.getFullYear() + 1 : start.getFullYear();
    const date = new Date(year, month - 1, day);
    if (date.getMonth() !== month - 1 || date.getDate() !== day)
        return null;
    title = wish.replace(/^.*?\b(?:until|till|to)\b\s*/i, '').trim().slice(0, 40) || 'Countdown';
    return {kind: 'countdown', title: title[0].toUpperCase() + title.slice(1),
        date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`};
}
