import Gio from 'gi://Gio';

const directory = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('icons');

export function icon(name) {
    return new Gio.FileIcon({file: directory.get_child(`ersa-${name}-symbolic.svg`)});
}
