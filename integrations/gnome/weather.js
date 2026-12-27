// A tile with the current conditions, from the same source as GNOME's own
// calendar: the location chosen in GNOME Weather.
import Clutter from 'gi://Clutter';
import GWeather from 'gi://GWeather';
import St from 'gi://St';
import * as Weather from 'resource:///org/gnome/shell/misc/weather.js';

const vertical = Clutter.Orientation.VERTICAL;

// The client cannot be torn down, so one serves every enable of the extension.
let client = null;

function degrees(info) {
    const [valid, value] = info.get_value_temp(GWeather.TemperatureUnit.DEFAULT);
    return valid ? `${Math.round(value)}°` : '–';
}

export class WeatherSection {
    constructor(settings, activated, key = 'show-weather') {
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
        this.changed = client.connect('changed', () => this.sync());
        settings.connectObject(`changed::${key}`, () => this.sync(), this.actor);
        this.sync();
    }

    update() {
        client.update();
        this.sync();
    }

    sync() {
        this.actor.visible = this.settings.get_boolean(this.key) && client.available;
        if (!this.actor.visible)
            return;
        const {info} = client;
        const ready = client.hasLocation && info.is_valid();
        this.icon.icon_name = ready ? info.get_symbolic_icon_name() : 'weather-few-clouds-symbolic';
        // The temperature takes the icon's place once there is one.
        this.icon.visible = !ready;
        this.temperature.visible = ready;
        this.place.visible = ready;
        if (!ready) {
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
        client.disconnect(this.changed);
        this.settings.disconnectObject(this.actor);
    }
}
