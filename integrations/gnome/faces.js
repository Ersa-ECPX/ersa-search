import Cairo from 'cairo';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';

const words = ['twelve', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven',
    'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];

export function timeWords(hour, minute) {
    const h = words[hour % 12];
    if (!minute)
        return [h, 'o’clock'];
    if (minute === 15 || minute === 30 || minute === 45)
        return [minute === 30 ? 'Half' : 'Quarter', minute === 45 ? 'to' : 'past',
            minute === 45 ? words[(hour + 1) % 12] : h];
    const tens = ['oh', '', 'twenty', 'thirty', 'forty', 'fifty'];
    return [h, ...(minute < 10 || minute >= 20 ? [tens[Math.floor(minute / 10)]] : []),
        ...(minute < 20 || minute % 10 ? [words[minute < 20 ? minute : minute % 10]] : [])];
}

function ink(cr, hex) {
    cr.setSourceRGB(...[0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255));
}

function text(cr, value, x, y, size, width, color = 'eef2ed', align = 0.5, weight = 'Semi-Bold') {
    const layout = PangoCairo.create_layout(cr);
    const font = Pango.FontDescription.from_string('Inter ' + weight);
    font.set_absolute_size(size * Pango.SCALE);
    layout.set_font_description(font);
    layout.set_text(value, -1);
    const [w, h] = layout.get_pixel_size();
    const scale = Math.min(1, width / Math.max(1, w));
    cr.save();
    cr.translate(x - w * scale * align, y - h * scale / 2);
    cr.scale(scale, scale);
    ink(cr, color);
    cr.newPath();
    cr.moveTo(0, 0);
    PangoCairo.show_layout(cr, layout);
    cr.newPath();
    cr.restore();
}

function dial(cr, now) {
    cr.translate(84, 84);
    ink(cr, 'eef2ed');
    cr.arc(0, 0, 73, 0, Math.PI * 2);
    cr.fill();
    for (let i = 0; i < 60; i++) {
        cr.save();
        cr.rotate(i * Math.PI / 30);
        ink(cr, i % 5 ? 'a7aaa9' : '1b2628');
        cr.rectangle(-0.7, -68, 1.4, i % 5 ? 3 : 7);
        cr.fill();
        cr.restore();
    }
    for (let i = 1; i <= 12; i++)
        text(cr, String(i), 50 * Math.sin(i * Math.PI / 6), -50 * Math.cos(i * Math.PI / 6), 15, 22, '1b2628');
    const minute = now.get_minute() + now.get_second() / 60;
    const hand = (turn, length, thickness, color) => {
        cr.save();
        cr.rotate(turn * Math.PI * 2);
        ink(cr, color);
        cr.rectangle(-thickness / 2, -length, thickness, length);
        cr.fill();
        cr.restore();
    };
    hand((now.get_hour() + minute / 60) / 12, 37, 5, '1b2628');
    hand(minute / 60, 58, 3, '1b2628');
    hand(now.get_second() / 60, 63, 1.5, 'd98827');
    ink(cr, '1b2628');
    cr.arc(0, 0, 4, 0, Math.PI * 2);
    cr.fill();
    ink(cr, 'e9a34b');
    cr.arc(0, 0, 2, 0, Math.PI * 2);
    cr.fill();
}

function midnight(cr, now) {
    cr.translate(84, 84);
    const minute = now.get_minute() + now.get_second() / 60;
    for (let i = 0; i < 60; i++) {
        cr.save();
        cr.rotate(i * Math.PI / 30);
        ink(cr, i % 5 ? '647674' : 'eef2ed');
        cr.rectangle(-0.8, -72, 1.6, i % 5 ? 3 : 8);
        cr.fill();
        cr.restore();
    }
    for (const [hour, x, y] of [[12, 0, -50], [3, 51, 0], [6, 0, 50], [9, -51, 0]])
        text(cr, String(hour), x, y, 20, 30, 'eef2ed', 0.5, 'Medium');
    for (const [turn, length, thickness, color] of [
        [(now.get_hour() + minute / 60) / 12, 35, 6, 'eef2ed'],
        [minute / 60, 56, 3, 'eef2ed'],
        [now.get_second() / 60, 66, 1.5, 'e9a34b'],
    ]) {
        cr.save();
        cr.rotate(turn * Math.PI * 2);
        ink(cr, color);
        cr.rectangle(-thickness / 2, -length, thickness, length);
        cr.fill();
        cr.restore();
    }
    ink(cr, 'e9a34b');
    cr.arc(0, 0, 3.5, 0, Math.PI * 2);
    cr.fill();
}

function daylight(cr, now) {
    const day = (now.get_hour() * 3600 + now.get_minute() * 60 + now.get_second()) / 86400;
    const start = -Math.PI / 2;
    const angle = start + day * Math.PI * 2;
    cr.translate(84, 84);
    cr.setLineWidth(4);
    ink(cr, '415553');
    cr.arc(0, 0, 70, 0, Math.PI * 2);
    cr.stroke();
    ink(cr, 'e9a34b');
    cr.arc(0, 0, 70, start, angle);
    cr.stroke();
    for (let hour = 0; hour < 24; hour += 3) {
        const tick = start + hour * Math.PI / 12;
        text(cr, String(hour).padStart(2, '0'), 55 * Math.cos(tick), 55 * Math.sin(tick),
            10, 24, '9eafaa', 0.5, 'Medium');
    }
    ink(cr, 'e9a34b');
    cr.arc(70 * Math.cos(angle), 70 * Math.sin(angle), 4, 0, Math.PI * 2);
    cr.fill();
    text(cr, now.format('%H:%M'), 0, -4, 32, 106);
    text(cr, now.format('%a, %-d %b'), 0, 19, 11, 92, '9eafaa', 0.5, 'Medium');
}

const dials = {analog: dial, midnight, daylight};

function dateFace(cr, now, city) {
    ink(cr, '142022');
    cr.rectangle(8, 8, 152, 100);
    cr.fill();
    text(cr, now.format('%-d'), 84, 56, 96, 124);
    ink(cr, '304042');
    cr.rectangle(8, 57, 152, 1.5);
    cr.fill();
    ink(cr, 'e9a34b');
    for (const x of [14, 154]) {
        cr.arc(x, 58, 2.6, 0, Math.PI * 2);
        cr.fill();
    }
    const days = now.add_months(1).add_days(-now.get_day_of_month()).get_day_of_month();
    ink(cr, '40504e');
    cr.rectangle(16, 118, 136, 3);
    cr.fill();
    ink(cr, 'e9a34b');
    cr.rectangle(16, 118, 136 * now.get_day_of_month() / days, 3);
    cr.fill();
    text(cr, now.format('%A'), 16, 135, 12, 70, 'eeeeee', 0);
    text(cr, now.format('%B'), 152, 135, 12, 61, 'eeeeee', 1);
    text(cr, now.format('%H:%M'), 16, 151, 11, 62, '9eafaa', 0);
    text(cr, city || now.format('%Y'), 152, 151, 11, 88, '9eafaa', 1);
}

function wideClock(cr, kind, now, city, width, height) {
    const scale = height / 168;
    cr.scale(scale, scale);
    const right = width / scale - 20;
    const left = 178;
    const available = right - left;
    if (kind === 'flip') {
        ink(cr, '142022');
        cr.rectangle(12, 12, 144, 144);
        cr.fill();
        text(cr, now.format('%-d'), 84, 82, 96, 130);
        ink(cr, '354543');
        cr.rectangle(12, 84, 144, 1);
        cr.fill();
        ink(cr, 'e9a34b');
        for (const x of [20, 148]) {
            cr.arc(x, 84, 2.5, 0, Math.PI * 2);
            cr.fill();
        }
        text(cr, city || now.format('%A'), left, 39, 21, available, 'eef2ed', 0);
        text(cr, now.format('%B %Y'), left, 64, 15, available, '9eafaa', 0, 'Medium');
        text(cr, now.format('%H:%M'), left, 105, 32, available, 'eef2ed', 0);
        const days = now.add_months(1).add_days(-now.get_day_of_month()).get_day_of_month();
        ink(cr, '40504e');
        cr.rectangle(left, 136, available, 3);
        cr.fill();
        ink(cr, 'e9a34b');
        cr.rectangle(left, 136, available * now.get_day_of_month() / days, 3);
        cr.fill();
    } else if (kind === 'daylight') {
        cr.save();
        daylight(cr, now);
        cr.restore();
        const leftMinutes = 1440 - now.get_hour() * 60 - now.get_minute();
        text(cr, city || 'Until midnight', left, 39, 16, available, '9eafaa', 0);
        text(cr, Math.floor(leftMinutes / 60) + 'h ' + leftMinutes % 60 + 'm', left, 84, 31, available, 'eef2ed', 0);
        text(cr, now.format('%A, %-d %b'), left, 130, 15, available, 'eef2ed', 0);
    } else if (Object.hasOwn(dials, kind)) {
        cr.save();
        dials[kind](cr, now);
        cr.restore();
        text(cr, city || now.format('%A'), left, 39, 17, available, '9eafaa', 0);
        text(cr, now.format('%H:%M'), left, 84, 44, available, 'eef2ed', 0);
        text(cr, now.format('%-d %B'), left, 130, 16, available, 'eef2ed', 0);
    } else if (kind === 'words') {
        const lines = timeWords(now.get_hour(), now.get_minute());
        text(cr, city || now.format('%A, %-d %B'), 20, 32, 15, right - 20, '9eafaa', 0);
        text(cr, lines.slice(0, -1).join(' '), 20, 79, 34, right - 20, 'eef2ed', 0);
        text(cr, lines.at(-1), 20, 121, 34, right - 20, 'e9a34b', 0);
    } else {
        text(cr, now.format('%H:%M'), 20, 84, 72, 210, '1b2628', 0);
        text(cr, city || now.format('%A'), right, 65, 17, 112, '1b2628', 1);
        text(cr, now.format('%-d %B'), right, 101, 15, 112, '1b2628', 1);
    }
}

export function clockFace(kind, timezone = '') {
    const zone = timezone ? GLib.TimeZone.new_identifier(timezone) : null;
    const city = zone ? timezone.split('/').at(-1).replaceAll('_', ' ') : '';
    const face = new St.DrawingArea({x_expand: true, y_expand: true});
    face.connect('repaint', () => {
        const cr = face.get_context();
        const [width, height] = face.get_surface_size();
        const now = zone ? GLib.DateTime.new_now(zone) : GLib.DateTime.new_now_local();
        if (width > height * 1.5) {
            wideClock(cr, kind, now, city, width, height);
            cr.$dispose();
            return;
        }
        const scale = Math.min(width, height) / 168;
        cr.translate((width - 168 * scale) / 2, (height - 168 * scale) / 2);
        cr.scale(scale, scale);
        if (Object.hasOwn(dials, kind))
            dials[kind](cr, now);
        else if (kind === 'flip')
            dateFace(cr, now, city);
        else if (kind === 'words') {
            const lines = timeWords(now.get_hour(), now.get_minute());
            lines.forEach((line, i) => text(cr, line, 16, 84 + (i - (lines.length - 1) / 2) * 37,
                34, 136, i === lines.length - 1 ? 'e9a34b' : 'f7f5ee', 0));
        } else {
            text(cr, city || now.format('%A'), 16, 29, 15, 136, '1b2628', 0);
            text(cr, now.format('%H:%M'), 84, 84, 55, 138, '1b2628');
            text(cr, now.format(city ? '%a, %-d %B' : '%-d %B'), 16, 139, 15, 136, '1b2628', 0);
        }
        if (city && Object.hasOwn(dials, kind))
            text(cr, city, 0, 81, 9, 100, '9eafaa');
        if (city && kind === 'words')
            text(cr, city, 16, 151, 11, 136, '9eafaa', 0);
        cr.$dispose();
    });
    return face;
}

// The desktop and gallery use the same drawing code. Dots carry event
// information independently of the date color, including on today's cell.
function drawMonth(cr, now, events, width, height) {
    const large = height > 200;
    const pad = large ? 20 : 12;
    const column = (width - pad * 2) / 7;
    const first = GLib.DateTime.new_local(now.get_year(), now.get_month(), 1, 0, 0, 0);
    const offset = first.get_day_of_week() % 7;
    const days = first.add_months(1).add_days(-1).get_day_of_month();
    const weeks = Math.ceil((days + offset) / 7);
    const start = large ? 86 : 46;
    const row = (height - start - (large ? 14 : 7)) / weeks;
    const center = i => pad + (i + 0.5) * column;
    const size = large ? 19 : 12;
    const month = now.format('%B');
    const year = now.format('%Y');
    text(cr, month, pad + 2, large ? 32 : 20, large ? 24 : 15, width - 2 * pad - 46, 'eef2ed', 0);
    text(cr, year, width - pad - 2, large ? 32 : 20, large ? 15 : 11, 44, '9eafaa', 1, 'Medium');
    const daysOfWeek = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    for (let i = 0; i < 7; i++) {
        const name = large ? first.add_days(i - offset).format('%a') : daysOfWeek[i];
        text(cr, name, center(i), large ? 67 : 37, large ? 13 : 10, column, '9eafaa', 0.5, 'Medium');
    }
    const marked = new Set();
    const monthStart = new Date(now.get_year(), now.get_month() - 1, 1);
    for (const event of events) {
        const date = new Date(Math.max(monthStart.getTime(), event.date.getTime()));
        date.setHours(0, 0, 0, 0);
        while (date < event.end && date.getMonth() === monthStart.getMonth() && date.getFullYear() === now.get_year()) {
            marked.add(date.getDate());
            date.setDate(date.getDate() + 1);
        }
    }
    for (let day = 1; day <= days; day++) {
        const index = offset + day - 1;
        const x = center(index % 7);
        const y = start + (Math.floor(index / 7) + 0.5) * row;
        const today = day === now.get_day_of_month();
        const dot = marked.has(day);
        if (today) {
            const radius = Math.min(column * 0.46, row * 0.49);
            ink(cr, 'e9a34b');
            cr.arc(x, y, radius, 0, Math.PI * 2);
            cr.fill();
        }
        text(cr, String(day), x, y - (dot ? (large ? 3 : 1.5) : 0), size, column,
            today ? '1b2628' : 'eef2ed', 0.5, today ? 'Bold' : 'Medium');
        if (dot) {
            ink(cr, today ? '1b2628' : '9eafaa');
            cr.arc(x, y + (large ? 12 : 6), large ? 2 : 1.25, 0, Math.PI * 2);
            cr.fill();
        }
    }
}

function eventTime(event, now) {
    const start = GLib.DateTime.new_from_unix_local(Math.floor(event.date.getTime() / 1000));
    const end = GLib.DateTime.new_from_unix_local(Math.floor(event.end.getTime() / 1000));
    const allDay = start.format('%H:%M') === '00:00' && end.format('%H:%M') === '00:00';
    const date = start.format('%F') === now.format('%F') ? '' : start.format('%b %-d  ');
    return date + (allDay ? 'All day' : start.format('%H:%M') + ' – ' + end.format('%H:%M'));
}

function drawAgenda(cr, now, events, width, height, besideMonth) {
    const large = height > 200;
    const wide = width > height && !besideMonth;
    const pad = large ? 22 : 14;
    const x = wide ? 146 : pad;
    const available = width - x - pad;
    const heading = large ? 31 : 21;
    const upcoming = events.filter(event => event.end > now.to_unix() * 1000)
        .sort((a, b) => a.date - b.date).slice(0, 3);
    if (wide) {
        text(cr, now.format('%A'), pad, 32, 14, 112, '9eafaa', 0, 'Medium');
        text(cr, now.format('%-d'), pad, 81, 66, 110, 'e9a34b', 0);
        text(cr, now.format('%B'), pad, 132, 17, 112, 'eef2ed', 0);
    }
    text(cr, 'Up next', x, heading, large ? 22 : 15, available, 'eef2ed', 0);
    if (!wide && !besideMonth)
        text(cr, now.format('%b %-d'), width - pad, heading, large ? 15 : 11, 80, '9eafaa', 1, 'Medium');
    if (!upcoming.length) {
        text(cr, 'No upcoming events', x, height / 2, large ? 17 : 13, available, '9eafaa', 0, 'Medium');
        return;
    }
    const start = large ? 62 : 36;
    const step = (height - start - (large ? 12 : 6)) / 3;
    for (const [index, event] of upcoming.entries()) {
        const y = start + step * index;
        if (index) {
            ink(cr, '374644');
            cr.rectangle(x, Math.round(y), available, 1);
            cr.fill();
        }
        const name = event.summary || 'Untitled event';
        const layout = PangoCairo.create_layout(cr);
        const font = Pango.FontDescription.from_string('Inter Semi-Bold');
        font.set_absolute_size((large ? 18 : 13) * Pango.SCALE);
        layout.set_font_description(font);
        layout.set_text(name, -1);
        layout.set_single_paragraph_mode(true);
        layout.set_width(available * Pango.SCALE);
        layout.set_ellipsize(Pango.EllipsizeMode.END);
        ink(cr, 'eef2ed');
        cr.moveTo(x, y + (large ? 18 : 4));
        PangoCairo.show_layout(cr, layout);
        cr.newPath();
        text(cr, eventTime(event, now), x, y + (large ? 57 : 28), large ? 14 : 11,
            available, '9eafaa', 0, 'Medium');
    }
}

export function drawCalendar(cr, kind, now, events, width, height) {
    if (kind === 'events') {
        drawAgenda(cr, now, events, width, height, false);
    } else if (width > height) {
        drawMonth(cr, now, events, 166, height);
        cr.save();
        cr.translate(166, 0);
        drawAgenda(cr, now, events, width - 166, height, true);
        cr.restore();
    } else {
        drawMonth(cr, now, events, width, height);
    }
}

export function calendarFace(kind) {
    const face = new St.DrawingArea({x_expand: true, y_expand: true});
    let events = [];
    let now = GLib.DateTime.new_now_local();
    face.updateEvents = items => {
        now = GLib.DateTime.new_now_local();
        events = items;
        face.queue_repaint();
    };
    face.connect('repaint', () => {
        const cr = face.get_context();
        const [width, height] = face.get_surface_size();
        drawCalendar(cr, kind, now, events, width, height);
        cr.$dispose();
    });
    return face;
}
