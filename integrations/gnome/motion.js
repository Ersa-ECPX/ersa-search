// How the bar's panels come and go: a short rise out of the bar with a fade.
// St's ease() follows GNOME's "reduce animation" setting.
import Clutter from 'gi://Clutter';

const RISE = 16;

export function reveal(actor) {
    actor.remove_all_transitions();
    actor.closing = false;
    if (!actor.visible) {
        actor.opacity = 0;
        actor.translation_y = RISE;
        actor.show();
    }
    actor.ease({opacity: 255, translation_y: 0, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
}

export function conceal(actor) {
    actor.remove_all_transitions();
    actor.closing = true;
    actor.ease({opacity: 0, translation_y: RISE, duration: 150, mode: Clutter.AnimationMode.EASE_IN_QUAD,
        onComplete: () => {
            actor.closing = false;
            actor.hide();
        }});
}

// Visible and not on its way out.
export function shown(actor) {
    return actor.visible && !actor.closing;
}
