import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class ErsaDockPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);
        let group;
        const section = title => {
            group = new Adw.PreferencesGroup({title});
            page.add(group);
        };
        const toggle = (key, title) => {
            const row = new Adw.SwitchRow({title});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
        };
        const number = (key, title, lower, upper, step, digits = 0) => {
            const row = new Adw.SpinRow({title, digits,
                adjustment: new Gtk.Adjustment({lower, upper, step_increment: step})});
            settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
        };
        const choice = (key, title, options) => {
            const values = Object.keys(options);
            const row = new Adw.ComboRow({title, model: Gtk.StringList.new(Object.values(options)),
                selected: Math.max(0, values.indexOf(settings.get_string(key)))});
            row.connect('notify::selected', () => settings.set_string(key, values[row.selected]));
            group.add(row);
        };

        section('Appearance');
        choice('visibility-mode', 'Bar visibility',
            {always: 'Always visible', intellihide: 'Hide when a window overlaps', autohide: 'Auto-hide'});
        number('icon-size', 'Icon size', 24, 64, 2);
        toggle('tint', 'Tint from the wallpaper or window');
        number('background-opacity', 'Background opacity', 0, 1, 0.05, 2);
        choice('running-indicator', 'Running indicator',
            {dot: 'Dot', windows: 'One dot per window', dash: 'Dash', none: 'None'});

        section('Calendar panel');
        toggle('show-weather', 'Show the weather');
        // Not offered while Ersa Intelligence is off.
        const off = GLib.build_filenamev([GLib.get_user_config_dir(), 'ersa-search', 'intelligence.disabled']);
        if (!GLib.file_test(off, GLib.FileTest.EXISTS))
            toggle('show-summary', 'Offer to summarize notifications with Ersa');
        toggle('show-year-progress', 'Show how much of the year has passed');
        toggle('show-day-progress', 'Show how much of the day has passed');

        section('Desktop widgets');
        toggle('desktop-clock', 'Clock');
        toggle('desktop-weather', 'Weather');
        toggle('desktop-events', 'Up next');
        toggle('desktop-calendar', 'Calendar');
        toggle('desktop-battery', 'Battery');
        const reset = new Adw.ButtonRow({title: 'Put widgets back in their places'});
        reset.connect('activated', () => settings.reset('widget-positions'));
        group.add(reset);

        section('Applications');
        toggle('show-favorites', 'Show pinned applications');
        toggle('show-running', 'Show running applications');
        toggle('show-trash', 'Show trash');
        toggle('show-ersa-menu', 'Show the Ersa menu');
        toggle('show-tooltips', 'Show names on hover');
        toggle('isolate-workspaces', 'Only show the current workspace');
        toggle('isolate-monitors', 'Only show the primary monitor');

        section('Actions');
        choice('click-action', 'Click', {focus: 'Focus', minimize: 'Focus or minimize',
            cycle: 'Cycle windows'});
        choice('scroll-action', 'Scroll', {cycle: 'Cycle windows', workspace: 'Switch workspace', none: 'Nothing'});
    }
}
