#!/bin/sh
# Installs the Ersa login screen system-wide. Run as root, or with DESTDIR set
# when building an image (then run "dconf update" inside the image).
#   install-gdm.sh [wallpaper]     install, with this picture behind the login
#   install-gdm.sh --remove        put GNOME's own login screen back
set -eu
cd "$(dirname "$0")/.."
root="${DESTDIR:-}"
extension="$root/usr/share/gnome-shell/extensions/gdm@ersa.dev"
profile="$root/etc/dconf/profile/gdm"
settings="$root/etc/dconf/db/gdm.d/50-ersa"
backgrounds="$root/usr/share/backgrounds/ersa"
marker='# Written by Ersa'

if [ -z "$root" ] && [ "$(id -u)" -ne 0 ]; then
    echo "Run this with sudo." >&2
    exit 1
fi

apply() {
    if [ -z "$root" ]; then
        dconf update
    else
        echo "Run 'dconf update' inside the image."
    fi
}

if [ "${1:-}" = --remove ]; then
    rm -rf "$extension" "$backgrounds"
    rm -f "$settings"
    if [ -f "$profile" ] && grep -q "^$marker" "$profile"; then
        rm -f "$profile"
    fi
    apply
    echo "GNOME's own login screen returns at the next start of GDM."
    exit 0
fi

wallpaper="${1:-}"
if [ -n "$wallpaper" ] && [ ! -f "$wallpaper" ]; then
    echo "No such picture: $wallpaper" >&2
    exit 1
fi

install -d "$extension/icons" "$(dirname "$profile")" "$(dirname "$settings")"
install -m 644 integrations/gnome-gdm/extension.js integrations/gnome-gdm/metadata.json \
    integrations/gnome-lock/common.js "$extension/"
cat integrations/gnome-lock/stylesheet.css integrations/gnome-gdm/login.css > "$extension/stylesheet.css"
chmod 644 "$extension/stylesheet.css"
install -m 644 integrations/gnome/icons/ersa-arrow-symbolic.svg "$extension/icons/"

# An existing profile is someone else's: it only needs to name the database.
if [ ! -f "$profile" ]; then
    printf '%s\nuser-db:user\nsystem-db:gdm\nfile-db:/usr/share/gdm/greeter-dconf-defaults\n' "$marker" > "$profile"
elif ! grep -q '^system-db:gdm$' "$profile"; then
    echo "Add the line 'system-db:gdm' to $profile, then run 'dconf update'." >&2
fi

printf "[org/gnome/shell]\nenabled-extensions=['gdm@ersa.dev']\n" > "$settings"
printf "\n[org/gnome/desktop/interface]\nfont-name='Inter 11'\n" >> "$settings"
if [ -n "$wallpaper" ]; then
    name="login.${wallpaper##*.}"
    install -D -m 644 "$wallpaper" "$backgrounds/$name"
    printf "\n[org/gnome/desktop/background]\npicture-uri='file:///usr/share/backgrounds/ersa/%s'\npicture-uri-dark='file:///usr/share/backgrounds/ersa/%s'\n" \
        "$name" "$name" >> "$settings"
fi
apply
echo "Installed. It shows the next time GDM starts (reboot)."
echo "If the login screen misbehaves: Ctrl+Alt+F3, log in, then"
echo "  sudo $(pwd)/scripts/install-gdm.sh --remove && sudo systemctl restart gdm"
