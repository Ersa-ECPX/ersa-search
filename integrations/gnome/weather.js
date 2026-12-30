// A tile with the current conditions, from the same source as GNOME's own
// calendar: the location chosen in GNOME Weather.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Weather from 'resource:///org/gnome/shell/misc/weather.js';

const vertical = Clutter.Orientation.VERTICAL;

// The client cannot be torn down, so one serves every enable of the extension.
let client = null;

let cities;

export function findCity(query) {
    if (!cities) {
        cities = [];
        const visit = location => {
            if (location.get_level() === GWeather.LocationLevel.CITY) {
                const city = location.get_name();
                const name = [city, location.get_country_name()].filter(Boolean).join(', ');
                cities.push({name, city, location});
                return;
            }
            for (let child = location.next_child(null); child; child = location.next_child(child))
                visit(child);
        };
        visit(GWeather.Location.get_world());
    }
    const normalized = query.trim().toLowerCase();
    const matches = cities.filter(city => city.name.toLowerCase() === normalized || city.city.toLowerCase() === normalized);
    if (!matches.length)
        throw new Error('City not found. Try a city and country, such as New Delhi, India.');
    if (matches.length > 1)
        throw new Error('Several cities match. Include the country name.');
    return matches[0];
}

function degrees(info) {
    const [valid, value] = info.get_value_temp(GWeather.TemperatureUnit.DEFAULT);
    return valid ? `${Math.round(value)}°` : '–';
}

export class WeatherSection {
    constructor(settings, activated, key = 'show-weather', location = '') {
        this.key = key;
        client ??= new Weather.WeatherClient();
        this.settings = settings;
        this.actor = new St.Button({style_class: 'ersa-section ersa-tile', can_focus: true,
            accessible_name: 'Open Weather', x_expand: true});
        const box = new St.BoxLayout({orientation: vertical, x_expand: true, y_expand: true});
        this.actor.set_child(box);
        this.icon = new St.Icon({icon_size: 40, x_align: Clutter.ActorAlign.START});
        this.temperature = new St.Label({style_class: 'ersa-figure'});
        const texts = new St.BoxLayout({orientation: vertical, y_expand: true, y_align: Clutter.ActorAlign.END});
        this.summary = new St.Label({style_class: 'ersa-tile-title'});
        this.summary.clutter_text.line_wrap = true;
        this.place = new St.Label({style_class: 'ersa-caption'});
        texts.add_child(this.summary);
        texts.add_child(this.place);
        box.add_child(this.icon);
        box.add_child(this.temperature);
        box.add_child(texts);

        this.actor.connect('clicked', () => {
            activated();
            client.activateApp();
        });
        this.location = location;
        if (location) {
            try {
                this.info = GWeather.Info.new(findCity(location).location);
                this.info.set_application_id('dev.ersa.search');
                this.info.set_enabled_providers(client.info.get_enabled_providers());
                this.changed = this.info.connect('updated', () => this.sync());
                this.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1800, () => {
                    this.update();
                    return GLib.SOURCE_CONTINUE;
                });
            } catch (error) {
                this.problem = error.message;
            }
        } else {
            this.changed = client.connect('changed', () => this.sync());
        }
        settings.connectObject(`changed::${key}`, () => this.sync(), this.actor);
        this.sync();
    }

    update() {
        if (this.info)
            this.info.update();
        else if (!this.location)
            client.update();
        this.sync();
    }

    sync() {
        this.actor.visible = this.key === 'desktop-weather' || this.settings.get_boolean(this.key) && client.available;
        if (!this.actor.visible)
            return;
        const info = this.info ?? client.info;
        const ready = !this.problem && (this.info || client.hasLocation) && info?.is_valid();
        this.icon.icon_name = ready ? info.get_symbolic_icon_name() : 'weather-few-clouds-symbolic';
        // The temperature takes the icon's place once there is one.
        this.icon.visible = !ready || this.key === 'desktop-weather';
        if (this.key === 'desktop-weather') {
            const sky = this.icon.icon_name;
            const theme = sky.includes('night') ? 'night' : sky.includes('clear') ? 'sunny'
                : /rain|shower|storm|overcast|fog/.test(sky) ? 'cloudy' : 'sky';
            this.actor.set_style_class_name('ersa-desktop-weather ' + theme);
            this.summary.clutter_text.line_wrap = false;
            this.place.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        }
        this.temperature.visible = ready;
        this.place.visible = ready || !!this.location;
        if (!ready) {
            if (this.location) {
                this.place.text = this.location;
                this.summary.text = this.problem || (this.info?.network_error() ? 'Forecast unavailable' : 'Waiting for forecast');
                return;
            }
            this.summary.text = !client.hasLocation ? 'Choose a location in Weather'
                : client.loading ? 'Loading the forecast…' : 'No forecast available';
            return;
        }
        this.temperature.text = degrees(info);
        const sky = info.get_conditions();
        this.summary.text = sky === '-' ? info.get_sky() : sky;
        this.place.text = info.location.get_city_name() ?? info.location.get_name();
    }

    destroy() {
        if (this.info) {
            GLib.source_remove(this.timer);
            this.info.disconnect(this.changed);
            this.info.abort();
        } else if (this.changed) {
            client.disconnect(this.changed);
        }
        this.settings.disconnectObject(this.actor);
    }
}
