// This catalog is also loaded by the preferences process, where Shell actors
// are unavailable. Factories only access Shell when a widget is mounted.
export const clocks = [
    ['clock', 'Digital clock'],
    ['analog', 'Analog clock'],
    ['midnight', 'Midnight dial'],
    ['daylight', '24-hour dial'],
    ['words', 'Word clock'],
    ['flip', 'Split-flap date'],
];

export const BUILT_INS = [
    ...clocks.map(([id, title]) => ({
        id, title, preview: {face: id},
        edit: 'timezone',
        create: (host, options) => host.modules.cards.clock(host, id, options),
    })),
    {
        id: 'world', title: 'World clock', preview: {blocks: [{text: 'Local time'}, {caption: 'Tokyo and London'}]},
        edit: 'cities',
        create: (host, options) => host.modules.cards.world(host, options),
    },
    {
        id: 'today', title: 'Today', preview: {blocks: [{text: 'Next appointment'}, {caption: 'Free time'}]},
        edit: 'calendar',
        create: (host, options) => host.modules.cards.today(host, options),
    },
    {
        id: 'countdown', title: 'Countdown', preview: {blocks: [{figure: '{days:2027-01-01}'}, {caption: 'Days left'}]},
        edit: 'countdown',
        create: (host, options) => host.modules.cards.countdown(host, options),
    },
    {
        id: 'music', title: 'Music', preview: {blocks: [{figure: '♫'}, {caption: 'Playback controls'}]},
        edit: 'player',
        create: (host, options) => host.modules.cards.music(host, options),
    },
    {
        id: 'weather', title: 'Weather', preview: {blocks: [{figure: '24°'}, {caption: 'Where you are'}]},
        edit: 'location',
        create: (host, options) => host.modules.cards.weather(host, options),
    },
    {
        id: 'events', title: 'Up next', preview: {blocks: [{text: 'Next three events'}, {caption: 'From Calendar'}]},
        edit: 'calendar',
        create: (host, options) => host.modules.cards.agenda(host, options),
    },
    {
        id: 'calendar', title: 'Calendar', preview: {month: true},
        edit: 'calendar',
        create: (host, options) => host.modules.cards.calendar(host, options),
    },
    {
        id: 'pomodoro', title: 'Pomodoro', preview: {blocks: [{figure: '25:00'}, {caption: 'Focus'}]},
        edit: 'duration',
        create: (host, options) => host.modules.cards.pomodoro(host, options),
    },
    {
        id: 'focus', title: 'Focus', preview: {blocks: [{figure: '25:00'}, {caption: 'One task at a time'}]},
        edit: 'focus',
        create: (host, options) => host.modules.cards.pomodoro(host, {...options, focus: true}),
    },
    {
        id: 'devices', title: 'Device Status', preview: {blocks: [{text: 'Connected devices'}, {caption: 'Battery levels'}]},
        create: host => host.modules.cards.devices(host),
    },
    {
        id: 'todos', title: 'Todos', preview: {blocks: [{text: 'Open tasks'}, {caption: 'Online Accounts'}]},
        edit: 'taskList',
        create: (host, options) => host.modules.cards.todos(host, options),
    },
    {
        id: 'battery', title: 'Battery', preview: {blocks: [{figure: '{battery}%'}, {caption: 'This computer and phone'}]},
        create: host => host.modules.cards.battery(host),
    },
];

// Subscribers receive the current catalog immediately, then a fresh snapshot
// after each registration or removal. A registration owns its own lifetime.
export class WidgetRegistry {
    constructor(definitions = BUILT_INS) {
        this.definitions = new Map();
        this.listeners = new Set();
        this.builtIns = new Set();
        this.replaceBuiltIns(definitions);
    }

    replaceBuiltIns(definitions) {
        const next = new Map();
        for (const definition of definitions)
            this.insert(next, definition);
        for (const [id, definition] of this.definitions) {
            if (!this.builtIns.has(id))
                this.insert(next, definition);
        }
        this.builtIns = new Set(definitions.map(({id}) => id));
        this.definitions = next;
        this.notify();
    }

    insert(target, definition) {
        const {id, title, preview, create} = definition;
        if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id) || id.startsWith('made-') ||
            !title || !preview || typeof create !== 'function')
            throw new Error('Invalid widget definition');
        if (target.has(id))
            throw new Error('Widget already registered: ' + id);
        target.set(id, definition);
    }

    register(definition) {
        const {id} = definition;
        this.insert(this.definitions, definition);
        this.notify();
        return () => {
            if (this.definitions.get(id) !== definition)
                return;
            this.definitions.delete(id);
            this.notify();
        };
    }

    subscribe(listener) {
        const deliver = definitions => listener(definitions);
        this.listeners.add(deliver);
        try {
            deliver([...this.definitions.values()]);
        } catch (error) {
            this.listeners.delete(deliver);
            throw error;
        }
        return () => this.listeners.delete(deliver);
    }

    notify() {
        const definitions = [...this.definitions.values()];
        for (const listener of [...this.listeners]) {
            if (this.listeners.has(listener))
                listener(definitions);
        }
    }
}

// A source starts on the first subscription and stops on the last. Its
// current value is replayed to late subscribers, including a null player.
export class WidgetSource {
    constructor(start = null) {
        this.start = start;
        this.listeners = new Set();
    }

    publish(value) {
        this.value = value;
        for (const listener of [...this.listeners]) {
            if (this.listeners.has(listener))
                listener(value);
        }
    }

    subscribe(listener) {
        const first = this.listeners.size === 0;
        // A subscription is independent even if the same callback is used twice.
        const deliver = value => listener(value);
        this.listeners.add(deliver);
        try {
            if (first && this.start)
                this.stop = this.start(value => this.publish(value));
            else if (Object.hasOwn(this, 'value'))
                deliver(this.value);
        } catch (error) {
            this.listeners.delete(deliver);
            throw error;
        }
        return () => {
            if (!this.listeners.delete(deliver) || this.listeners.size || !this.start)
                return;
            this.stop?.();
            this.stop = null;
            delete this.value;
        };
    }
}
