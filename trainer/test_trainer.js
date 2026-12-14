// Runs the trainer outside Max with stand-ins for the jsui globals (drawing,
// timers, the save file, the Live API) and plays through every lesson, so a
// typo, a lesson that cannot be finished or a stage that cannot be reached
// shows up here instead of in Ableton.
//
// Usage: node test_trainer.js

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const noop = () => {};
const SAVE_DIR = "C:/library/";
const files = {};           // the fake disk, shared by every trainer instance

const MISSED_ENGLISH = {};
const GLUED_ENGLISH = {};
if (process.env.SMK_LANG === "en") {
    process.on("exit", () => {
        const lines = Object.keys(MISSED_ENGLISH);
        fs.writeFileSync(path.join(__dirname, "missed_en.json"), JSON.stringify(lines, null, 1));
        fs.writeFileSync(path.join(__dirname, "glued_en.json"), JSON.stringify(GLUED_ENGLISH, null, 1));
        console.log("lines without English: " + lines.length + " (missed_en.json); lines glued from pieces: "
                    + Object.keys(GLUED_ENGLISH).length + " (glued_en.json)");
        fs.writeFileSync(path.join(__dirname, "failed_en.json"), JSON.stringify(FAILED_IN_ENGLISH, null, 1));
        console.log("checks failed with the English screen: " + FAILED_IN_ENGLISH.length + " (failed_en.json)");
        if (lines.length > 0 || FAILED_IN_ENGLISH.length > 0) {
            process.exitCode = 1;
        }
    });
}

// With the English screen a failed check is written down and the run goes on:
// the point of that run is the whole list of what does not fit or has no English.
const FAILED_IN_ENGLISH = [];
function check(condition, message) {
    if (!condition) {
        if (process.env.SMK_LANG === "en") {
            FAILED_IN_ENGLISH.push(message);
            return;
        }
        throw new Error(message);
    }
}

const OWN = "this_device canonical_parent";
const MASTER = "live_set master_track";
const RETURN_A = "live_set return_tracks 0";

// The state of the fake Ableton. Paths not listed here do not exist. The
// tempo is one no genre lesson asks for, so no tempo check holds by itself.
function freshLive() {
    const live = {
        "live_set": { metronome: 0, is_playing: 0, tempo: 200, record_mode: 0, loop: 0, scale_mode: 0,
                      midi_recording_quantization: 0, session_automation_record: 0,
                      clip_trigger_quantization: 4, session_record: 0, count_in_duration: 0,
                      loop_length: 4, song_length: 5,
                      counts: { tracks: 4, return_tracks: 2, scenes: 8, cue_points: 0 } },
        "live_app view": { focused_document_view: "Session" },
        [OWN]: { arm: 0, mute: 0, solo: 0, is_frozen: 0, is_grouped: 0, counts: { clip_slots: 8, arrangement_clips: 0 } },
        [MASTER]: { counts: {} },
        [RETURN_A]: { counts: {} },
        "live_set return_tracks 1": { counts: {} },
        "live_set tracks 0 mixer_device volume": { value: 0.85 },
        [OWN + " mixer_device sends 0"]: { value: 0 },
        [OWN + " mixer_device panning"]: { value: 0 },
    };
    for (let i = 0; i < 8; i++) {
        live[OWN + " clip_slots " + i] = { has_clip: 0 };
        // a new clip is one bar long, loops and is empty
        live[OWN + " clip_slots " + i + " clip"] = { is_playing: 0, has_envelopes: 0, length: 4, looping: 1, notes: [] };
    }
    return live;
}

// The clips of the trainer's track that exist, as the fake keeps them.
function clipsOf(live) {
    return [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => live[OWN + " clip_slots " + i].has_clip).map((i) => live[OWN + " clip_slots " + i + " clip"]);
}

// The clip a player would be working in: the newest one.
function openClip(live) {
    const clips = clipsOf(live);
    check(clips.length > 0, "a step about a clip comes before any step that makes one");
    return clips[clips.length - 1];
}

let noteIds = 0;

// A drawn note: on a beat, a sixteenth long, struck at 100.
function addNote(clip, pitch, start, duration, velocity) {
    clip.notes.push({ note_id: ++noteIds, pitch, start_time: start, duration: duration || 0.25, velocity: velocity || 100, mute: 0 });
}

// The first whole beat of the clip that no note begins on.
function freeBeat(clip) {
    let beat = 0;
    while (clip.notes.some((n) => Math.abs(n.start_time - beat) < 0.01)) {
        beat++;
    }
    return beat;
}

// Which knobs each device class needs, gathered from the lessons themselves
// (filled in once the first trainer exists). A pattern stands for one name.
const PATTERN_SAMPLES = {
    "^LP Mod Amt [12]$": "LP Mod Amt 1",
    "^(Osc 1 Oct|Transpose)$": "Osc 1 Oct",
    "^[LR] 16th$": "L 16th",
    "^[1-8] Gain A$": "3 Gain A",
    "^[1-8] Frequency A$": "3 Frequency A",
    "^Legato( On)?$": "Legato On",
    "^LFO 1 (Freq|Synced)$": "LFO 1 Freq",
    "^(F On|Filter On)$": "F On",
    "^(S Start|Start)$": "S Start",
    "^LFO (Freq|Ratio|Time|Synced)$": "LFO Freq",
    "^(Formant|Frequency|Filter Morph)$": "Formant",
    "^(Input Gain|Gain)$": "Input Gain",
    "^(Drive|Gain)$": "Drive",
};
const KNOBS = {};
const SWITCHES = /On$|On\/Off$/;

function knobName(wanted) {
    if (wanted.charAt(0) !== "^") {
        return wanted.split(",")[0];
    }
    check(PATTERN_SAMPLES[wanted] && new RegExp(wanted).test(PATTERN_SAMPLES[wanted]), "no sample name for the pattern " + wanted);
    return PATTERN_SAMPLES[wanted];
}

function makeDevice(cls) {
    const names = ["Device On"].concat((KNOBS[cls] || []).filter((name) => name !== "Device On"));
    const device = {
        cls,
        params: names.map((name) => ({ name, original_name: name, min: 0, max: 1,
                                       value: name === "Device On" ? 1 : (SWITCHES.test(name) ? 0 : 0.5) })),
        chains: [],
        // settings of the device that are not knobs; Drift lists its voice modes
        props: cls === "Drift" ? { voice_mode_list: ["Poly", "Mono", "Stereo", "Unison"] } : {},
    };
    if (cls === "DrumGroupDevice") {
        device.chains = [[makeDevice("DrumCell")], [makeDevice("DrumCell")]];
    }
    return device;
}

// A trainer and some instrument the lessons never ask for. Not a box of
// drums: the trainer counts only the rhythm of what is played into one.
function freshDevices() {
    return { [OWN]: [makeDevice("MxDeviceMidiEffect"), makeDevice("PluginDevice")], [MASTER]: [], [RETURN_A]: [], "live_set return_tracks 1": [] };
}

// Every device of the wanted classes on a track, racks opened one level.
function devicesOf(t, track, classes) {
    const out = [];
    for (const device of t.devices[track]) {
        out.push(device);
        for (const chain of device.chains) {
            out.push(...chain);
        }
    }
    return out.filter((device) => classes.split(",").indexOf(device.cls) >= 0);
}

function addDevice(t, track, classes) {
    const device = makeDevice(classes.split(",")[0]);
    // A MIDI effect dropped on a track may well land in front of the trainer.
    if (/^Midi/.test(device.cls)) {
        t.devices[track].unshift(device);
    } else {
        t.devices[track].push(device);
    }
}

function turnKnob(t, track, classes, wanted, direction) {
    const name = knobName(wanted);
    const devices = devicesOf(t, track, classes);
    check(devices.length > 0, "a knob step for " + classes + " comes before any step that adds the device");
    const knob = devices[0].params.filter((p) => p.name === name)[0];
    check(knob, classes + " has no knob " + name);
    if (direction === "up") {
        knob.value = Math.min(1, knob.value + 0.3);
    } else if (direction === "down") {
        knob.value = Math.max(0, knob.value - 0.3);
    } else if (direction === "on") {
        knob.value = 1;
    } else if (direction === "off") {
        knob.value = 0;
    } else if (direction === "changed") {
        knob.value += 1;
    } else if (direction.substring(0, 3) === "is ") {
        knob.value += 1;
        knob.text = direction.substring(3);
    } else {
        knob.value = knob.value > 0.5 ? knob.value - 0.3 : knob.value + 0.3;
    }
}

// How a player would satisfy the checks that take arguments.
const LIVE_ACTIONS = {
    tempo: (t, a) => { t.live["live_set"].tempo = (Number(a[0]) + Number(a[1])) / 2; },
    device: (t, a) => addDevice(t, OWN, a[0]),
    masterDevice: (t, a) => addDevice(t, MASTER, a[0]),
    returnDevice: (t, a) => addDevice(t, RETURN_A, a[0]),
    knob: (t, a) => turnKnob(t, OWN, a[0], a[1], a[2]),
    masterKnob: (t, a) => turnKnob(t, MASTER, a[0], a[1], a[2]),
    returnKnob: (t, a) => turnKnob(t, RETURN_A, a[0], a[1], a[2]),
    simplerMode: (t, a) => {
        const simpler = devicesOf(t, OWN, "OriginalSimpler")[0];
        check(simpler, "a Simpler step comes before any step that adds Simpler");
        simpler.playback_mode = Number(a[0]);
    },
    voice: (t, a) => {
        const drift = devicesOf(t, OWN, "Drift")[0];
        check(drift, "a voice mode step comes before any step that adds Drift");
        drift.props.voice_mode_index = drift.props.voice_mode_list.indexOf(a[0]);
        check(drift.props.voice_mode_index >= 0, "Drift has no voice mode " + a[0]);
    },
    setting: (t, a) => {
        const device = devicesOf(t, OWN, a[0])[0];
        check(device, "a step about a setting of " + a[0] + " comes before any step that adds the device");
        device.props[a[1]] = Number(a[2]);
    },
    order: (t, a) => {
        const list = t.devices[OWN];
        const first = list.filter((d) => a[0].split(",").indexOf(d.cls) >= 0)[0];
        const second = list.filter((d) => a[1].split(",").indexOf(d.cls) >= 0)[0];
        check(first && second, "nothing to put in order for " + a.join(" before "));
        list.splice(list.indexOf(first), 1);
        list.splice(list.indexOf(second), 0, first);
    },
    // ---- the sequencer: what a player does to the notes of the open clip
    notesAdded: (t, a) => {
        const clip = openClip(t.live);
        for (let i = 0; i < Number(a[0]); i++) {
            addNote(clip, 60, freeBeat(clip));
        }
    },
    notesRemoved: (t, a) => {
        let left = Number(a[0]);
        for (const clip of clipsOf(t.live).reverse()) {
            left -= clip.notes.splice(0, left).length;
        }
        check(left === 0, "nothing left to erase");
    },
    clipStack: (t, a) => {
        const clip = openClip(t.live);
        const beat = freeBeat(clip);
        [57, 60, 64, 67, 71].slice(0, Number(a[0])).forEach((pitch) => addNote(clip, pitch, beat));
    },
    clipPitches: (t, a) => {
        const clip = openClip(t.live);
        for (let i = 0; i < Number(a[0]); i++) {
            addNote(clip, 72 + i, freeBeat(clip));
        }
    },
    clipLong: (t, a) => {
        const clip = openClip(t.live);
        if (clip.notes.length === 0) {
            addNote(clip, 60, 0);
        }
        clip.notes[0].duration = Number(a[0]);
    },
    clipVel: (t, a) => {
        const clip = openClip(t.live);
        const note = clip.notes.filter((n) => n.velocity === 100)[0];
        check(note, "no note left to change the force of");
        note.velocity = Number(a[0]);
    },
    clipLength: (t, a) => { openClip(t.live).length = Number(a[0]); },
    arrClips: (t, a) => { t.live[OWN].counts.arrangement_clips = Number(a[0]); },
    loopLength: (t, a) => { t.live["live_set"].loop_length = Number(a[0]); },
    songLength: (t, a) => { t.live["live_set"].song_length = Number(a[0]) + 1; },
};

// How a player would satisfy each plain Ableton check.
const LIVE_SOLUTIONS = {
    clipAdded: (live) => {
        const free = [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => !live[OWN + " clip_slots " + i].has_clip)[0];
        live[OWN + " clip_slots " + free].has_clip = 1;
    },
    clipAutomation: (live) => {
        live[OWN + " clip_slots 2"].has_clip = 1;
        live[OWN + " clip_slots 2 clip"].has_envelopes = 1;
    },
    automationArm: (live) => { live["live_set"].session_automation_record = 1; },
    loopOn: (live) => { live["live_set"].loop = 1; },
    scaleOn: (live) => { live["live_set"].scale_mode = 1; },
    quantizeOn: (live) => { live["live_set"].midi_recording_quantization = 5; },
    muted: (live) => { live[OWN].mute = 1; },
    unmuted: (live) => { live[OWN].mute = 0; },
    soloed: (live) => { live[OWN].solo = 1; },
    unsoloed: (live) => { live[OWN].solo = 0; },
    panMoved: (live) => { live[OWN + " mixer_device panning"].value = 0.4; },
    frozen: (live) => { live[OWN].is_frozen = 1; },
    grouped: (live) => { live[OWN].is_grouped = 1; },
    metronomeOn: (live) => { live["live_set"].metronome = 1; },
    playing: (live) => { live["live_set"].is_playing = 1; },
    stopped: (live) => { live["live_set"].is_playing = 0; },
    tempo90: (live) => { live["live_set"].tempo = 90; },
    armed: (live) => { live["this_device canonical_parent"].arm = 1; },
    // a clip that was there before the lesson has notes in it
    hasClip: (live) => {
        live["this_device canonical_parent clip_slots 2"].has_clip = 1;
        [0, 1, 2, 3].forEach((beat) => addNote(live["this_device canonical_parent clip_slots 2 clip"], 60, beat));
    },
    clipOffGrid: (live) => {
        const clip = openClip(live);
        if (clip.notes.length === 0) {
            addNote(clip, 60, 0);
        }
        clip.notes[0].start_time += 1 / 3;
    },
    clipOnGrid: (live) => { openClip(live).notes.forEach((n) => { n.start_time = Math.round(n.start_time * 4) / 4; }); },
    clipOffBeat: (live) => { const clip = openClip(live); addNote(clip, 60, freeBeat(clip) + 0.5); },
    clipLoopOff: (live) => { openClip(live).looping = 0; },
    clipLoopOn: (live) => { openClip(live).looping = 1; },
    quantChanged: (live) => { live["live_set"].clip_trigger_quantization = live["live_set"].clip_trigger_quantization === 4 ? 7 : 4; },
    sessionRecord: (live) => { live["live_set"].session_record = 1; live["live_set"].is_playing = 1; },
    countInOn: (live) => { live["live_set"].count_in_duration = 1; },
    sceneAdded: (live) => { live["live_set"].counts.scenes++; },
    locatorAdded: (live) => { live["live_set"].counts.cue_points++; },
    arrClipAdded: (live) => { live[OWN].counts.arrangement_clips++; },
    loopOff: (live) => { live["live_set"].loop = 0; },
    songLonger: (live) => { live["live_set"].song_length += 16; },
    // a playing clip and the record button both start Ableton's transport
    clipPlaying: (live) => {
        if (clipsOf(live).length === 0) {
            live["this_device canonical_parent clip_slots 2"].has_clip = 1;
        }
        openClip(live).is_playing = 1;
        live["live_set"].is_playing = 1;
    },
    recordOn: (live) => { live["live_set"].record_mode = 1; live["live_set"].is_playing = 1; },
    arrangement: (live) => { live["live_app view"].focused_document_view = "Arranger"; },
    session: (live) => { live["live_app view"].focused_document_view = "Session"; },
    newTrack: (live) => { live["live_set"].counts.tracks++; },
    deviceAdded: (live, t) => addDevice(t, OWN, "Reverb"),
    volumeMoved: (live) => { live["live_set tracks 0 mixer_device volume"].value -= 0.2; },
    sendUp: (live) => { live["this_device canonical_parent mixer_device sends 0"].value = 0.5; },
};

// One trainer instance. withLive = false stands for a place without the Live API.
// shared = the Globals of Max, which every device of a Live Set sees; without
// it the trainer finds no Global, as outside Max.
// unseen = the device is on a track that is not the selected one: it is
// loaded but never painted.
function createTrainer(withLive, shared, unseen) {
    const t = { sent: [], midiDialog: [], rectangles: 0, live: freshLive(), devices: freshDevices(), tasks: [], time: 1000000 };
    const mgraphics = new Proxy({}, {
        get(target, name) {
            if (name === "rectangle") {
                return (x, y, w, h) => {
                    if (!(w > 0 && h > 0) || [x, y, w, h].some((v) => typeof v !== "number" || isNaN(v))) {
                        throw new Error("bad rectangle " + [x, y, w, h].join(","));
                    }
                    // off the device, or over the frame of the stage on the right
                    const b = t.bounds || { w: 1e9, h: 1e9, sx: 1e9, sw: 0 };
                    const rail = b.compositions;
                    const overRail = rail && x >= rail[0] - 1 && x + w <= rail[0] + rail[2] + 1;
                    const outsideStage = x >= b.sx - 1 && (x + w > b.sx + b.sw + 1 || y < 4 || y + h > 165);
                    if (x < 0 || y < 0 || x + w > b.w || y + h > b.h || (outsideStage && !overRail)) {
                        t.astray = t.astray || [x, y, w, h].join(",");
                    }
                    t.rectangles++;
                };
            }
            return name in target ? target[name] : noop;
        },
        set(target, name, value) {
            target[name] = value;
            return true;
        }
    });
    // A task that is scheduled waits in t.tasks until the test fires it
    // (t.fire); the ticker, which repeats, is driven by t.ticks as before.
    function Task(work) {
        this.repeat = noop;
        this.schedule = (ms) => { t.tasks.push({ task: this, work, ms: ms || 0, due: t.time + (ms || 0) }); };
        this.cancel = () => { t.tasks = t.tasks.filter((entry) => entry.task !== this); };
    }
    function File(name, access) {
        this.isopen = access !== "read" || name in files;
        this.position = 0;
        Object.defineProperty(this, "eof", {
            get: () => (files[name] || "").length,
            set: (length) => {
                files[name] = (files[name] || "").slice(0, length);
                this.position = Math.min(this.position, length);
            },
        });
        this.readstring = (length) => {
            const text = (files[name] || "").slice(this.position, this.position + length);
            this.position += text.length;
            return text;
        };
        this.readbytes = (length) => {
            const part = (files[name] || []).slice(this.position, this.position + length);
            this.position += part.length;
            const bytes = vm.runInContext("[]", sandbox);
            for (let i = 0; i < part.length; i++) {
                bytes.push(typeof part === "string" ? part.charCodeAt(i) : part[i]);
            }
            return bytes;
        };
        this.readline = (length) => {
            const lineEnd = (files[name] || "").indexOf("\n", this.position);
            const limit = lineEnd < 0 ? length : Math.min(length, lineEnd - this.position + 1);
            return this.readstring(limit).replace(/\r?\n$/, "");
        };
        this.writestring = (text) => {
            const old = files[name] || "";
            files[name] = old.slice(0, this.position) + text + old.slice(this.position + text.length);
            this.position += text.length;
        };
        this.close = noop;
    }
    // Devices, their chains and their knobs live in t.devices; everything else
    // is a plain path in t.live.
    function lookUp(objectPath) {
        const parts = /^(.+?) devices (\d+)(?: chains (\d+)(?: devices (\d+))?)?(?: parameters (\d+))?$/.exec(objectPath);
        if (!parts || !t.devices[parts[1]]) {
            return t.live[objectPath];
        }
        let device = t.devices[parts[1]][Number(parts[2])];
        if (device && parts[3] !== undefined) {
            const chain = device.chains[Number(parts[3])];
            if (!chain) {
                return undefined;
            }
            if (parts[4] === undefined) {
                return parts[5] === undefined ? { counts: { devices: chain.length } } : undefined;
            }
            device = chain[Number(parts[4])];
        }
        if (!device) {
            return undefined;
        }
        if (parts[5] !== undefined) {
            return device.params[Number(parts[5])];
        }
        return Object.assign({ class_name: device.cls, playback_mode: device.playback_mode || 0,
                               counts: { parameters: device.params.length, chains: device.chains.length } }, device.props || {});
    }
    function LiveAPI(objectPath) {
        const object = () => lookUp(objectPath);
        this.id = object() ? "7" : "0";
        // A list comes back as it is, anything else as a list of one. The list
        // is made inside the trainer's own world, as Max would make it: an
        // array from outside is not an Array to the code in there.
        this.get = (property) => {
            const value = object()[property];
            const list = vm.runInContext("[]", sandbox);
            list.push(...(Array.isArray(value) ? value : [value]));
            return list;
        };
        // what a list parameter shows; unknown until the player picks an entry
        // and the notes of a clip, which Ableton hands over as a text
        this.call = (name, fromPitch, pitchSpan, fromTime, timeSpan) => {
            if (name === "get_notes_extended") {
                const notes = object().notes;
                return JSON.stringify({ notes: notes && notes.filter((note) =>
                    note.pitch >= fromPitch && note.pitch < fromPitch + pitchSpan
                    && note.start_time >= fromTime && note.start_time < fromTime + timeSpan) });
            }
            return name === "str_for_value" ? (object().text || "") : undefined;
        };
        this.getcount = (children) => (children === "devices" && t.devices[objectPath]
            ? t.devices[objectPath].length : object().counts[children]);
    }
    const sandbox = {
        mgraphics, Task, File,
        patcher: {
            filepath: SAVE_DIR + "SMK Trainer.amxd",
            getnamed: (name) => name === "smk_midi_chooser"
                ? { message: (...args) => t.midiDialog.push(args) }
                : null,
        },
        outlet: (...args) => t.sent.push(args),
        post: noop,
    };
    if (withLive) {
        sandbox.LiveAPI = LiveAPI;
    }
    if (shared) {
        sandbox.Global = function (name) {
            return (shared[name] = shared[name] || {});
        };
    }
    vm.createContext(sandbox);
    for (const file of ["sprites_data.js", "midi_import.js", "smk_trainer.js", "lang_en.js", "lang_en_rules.js"]) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, file), "utf8"), sandbox, { filename: file });
    }
    // SMK_LANG=en plays everything with the English screen and collects the
    // lines that found no English (written to missed_en.json at the end).
    if (process.env.SMK_LANG === "en") {
        vm.runInContext("lang = 'en';", sandbox);
        sandbox.enMissed = MISSED_ENGLISH;
        sandbox.enGlued = GLUED_ENGLISH;
    }
    // Time stands still unless the test lets ticks pass: 83 ms each, as in Max.
    t.time = 1000000;
    sandbox.nowMs = () => t.time;
    t.box = sandbox;
    t.run = (code) => vm.runInContext(code, sandbox);
    // the edges nothing may be drawn beyond: the device, and the frame of the stage
    t.bounds = { w: t.run("W"), h: t.run("H"), sx: t.run("SX"), sw: t.run("SW"), compositions: t.run("BUTTONS.compositions") };
    t.press = (pitches) => { pitches.forEach((p) => sandbox.note(p, 100)); sandbox.paint(); };
    t.release = (pitches) => { pitches.forEach((p) => sandbox.note(p, 0)); sandbox.paint(); };
    t.releaseAll = () => t.release(t.run("held.slice()"));
    // Lets the task scheduled first do its work, after the time it asked for.
    t.fire = () => {
        const entry = t.tasks.shift();
        t.time = Math.max(t.time, entry.due);
        entry.work();
        return entry.ms;
    };
    t.ticks = (n) => { for (let i = 0; i < n; i++) { t.time += 83; sandbox.tick(); sandbox.paintedAt = sandbox.clock; } sandbox.paint(); };
    // A deliberate click: the player has waited at least half a second.
    t.click = (button) => {
        const rect = t.run("BUTTONS." + button);
        t.time += 500;
        sandbox.onclick(rect[0] + 3, rect[1] + 3);
    };
    // A double click, the three ways Max has been seen or may be expected to
    // report it. "old": the second press comes as a double click only (a real
    // mouse in Live 12.4). "max9": it comes as a click and then once more as
    // a double click (clicks made by a script). "swapped": the same two in
    // the other order. gap = ms between the two presses: 140 for a hand or a
    // bouncing button, 12 for a burst.
    t.doubleClick = (button, way, gap) => {
        const rect = t.run("BUTTONS." + button);
        const x = rect[0] + 3, y = rect[1] + 3;
        t.time += 500;
        sandbox.onclick(x, y);
        t.time += gap || 140;
        if (way === "old") {
            sandbox.ondblclick(x, y);
        } else if (way === "swapped") {
            sandbox.ondblclick(x, y);
            t.time += 1;
            sandbox.onclick(x, y);
        } else {
            sandbox.onclick(x, y);
            t.time += 1;
            sandbox.ondblclick(x, y);
        }
    };
    t.clickWheel = (ring, index) => {
        const angle = (-90 + index * 30) * Math.PI / 180;
        const radius = ring === 0 ? 66 : 40;
        t.time += 500;
        sandbox.onclick(86 + radius * Math.cos(angle), 85 + radius * Math.sin(angle));
    };
    if (unseen) {
        return t;   // it waits for the task that wakes it up
    }
    sandbox.paint(); // the first paint loads the save file and starts the timer
    t.tasks.length = 0;     // the wake-up has nothing left to do
    return t;
}

// One plain click a few milliseconds after the previous one.
function trainerClickFast(t, button) {
    const rect = t.run("BUTTONS." + button);
    t.time += 8;
    t.box.onclick(rect[0] + 3, rect[1] + 3);
}

// Does what the current step asks for, the way a player would.
function solveStep(t) {
    const s = t.run("currentStep()");
    const before = t.run("step");
    if (s.any) {
        t.press([60]);
        t.release([60]);
    } else if (s.click) {
        t.clickWheel(0, 0);
        t.box.stopPreview();
    } else if (s.live) {
        const parts = s.live.split(":");
        check(LIVE_SOLUTIONS[parts[0]] || LIVE_ACTIONS[parts[0]], "no way to solve the Ableton check " + s.live);
        t.ticks(18);
        // Two devices may happen to stand in the wanted order from the start;
        // every other check must wait for the player.
        if (t.run("step") === before) {
            if (LIVE_ACTIONS[parts[0]]) {
                LIVE_ACTIONS[parts[0]](t, parts.slice(1));
            } else {
                LIVE_SOLUTIONS[parts[0]](t.live, t);
            }
            t.ticks(7);
        } else {
            check(parts[0] === "order", "check " + s.live + " passed before anything was done");
        }
    } else if (s.manual) {
        check(t.run("mainAction()") === "ГОТОВО", "manual step without a confirm button");
        t.click("main");
    } else if (s.tune) {
        // a note of a tune moves on the moment its key goes down
        t.press(s.show);
        t.release(s.show);
    } else {
        t.press(s.show);
        check(t.run("achieved") === true, t.run("current.id") + " step " + before + " (" + s.label + "): its own notes " + s.show + " were rejected");
        if (s.hold) {
            // only the moving voice lets go; the held part stays down
            t.release([s.show[s.show.length - 1]]);
            check(t.run("step") === before + 1 || t.run("phase") === "done", "hold step did not advance when the moving note was released");
        }
        t.releaseAll();
    }
    check(t.run("step") === before + 1 || t.run("phase") === "done",
          t.run("current.id") + " step " + before + " (" + s.label + ") did not finish");
}

// A clip with a tune in it on the trainer's own track: 32 bars, a note on
// every beat with a lower one under it, which is the accompaniment.
function clipWithTune(live, bars) {
    live[OWN + " clip_slots 0"].has_clip = 1;
    const clip = live[OWN + " clip_slots 0 clip"];
    for (let beat = 0; beat < bars * 4; beat++) {
        addNote(clip, 60 + [0, 2, 4, 5, 7, 9, 11, 12][(beat * 3 + Math.floor(beat / 4)) % 8], beat, 0.5);
        addNote(clip, 48, beat, 0.5);
    }
    return clip;
}

function playLesson(t, id, withMistake) {
    t.live = freshLive(); // every lesson meets Ableton in its default state
    t.devices = freshDevices();
    if (id.indexOf("ownmelody/") === 0) {
        clipWithTune(t.live, 32);   // the lessons of this stage read a clip of the player
    }
    t.run("selectLesson(LESSONS.filter(function (l) { return l.id === '" + id + "'; })[0])");
    check(t.run("phase") === "intro", id + " should be open, got " + t.run("phase"));
    t.box.paint();
    t.click("main"); // START
    check(t.run("phase") === "run", id + " did not start");
    const total = t.run("steps.length");
    check(total > 0, id + " has no steps");
    for (let i = 0; i < total; i++) {
        const s = t.run("currentStep()");
        if (withMistake && i === 0 && (s.pcs.length > 0 || s.drums) && !s.any) {
            const wrongKey = s.drums ? 50 : [61, 63, 66, 68, 70, 60, 62].find((p) => s.pcs.indexOf(p % 12) < 0 && !(s.hold && s.hold.indexOf(p % 12) >= 0));
            t.press([wrongKey]);
            check(t.run("wrong") === true && t.run("mistakes") === 1, id + ": wrong key " + wrongKey + " not flagged");
            t.release([wrongKey]);
        }
        solveStep(t);
    }
    check(t.run("phase") === "done", id + " did not finish");
    t.ticks(2);
    return t.run("reward");
}

// ---------------------------------------------------------------- the run

// Keyboard layouts and learning must leave actual MIDI, scores and drum pads alone.
{
    const dev = createTrainer(true), sibling = createTrainer(true), b = dev.box;
    const clickAt = (rect) => {
        dev.time += 500;
        b.onclick(rect[0] + 2, rect[1] + 2);
        b.paint();
    };
    const control = (key) => clickAt(b.KEYBOARD_CONTROLS[key]);
    const checkRange = (low, high) => {
        check(b.LOW_NOTE === low && b.HIGH_NOTE === high, "wrong keyboard range " + b.LOW_NOTE + "-" + b.HIGH_NOTE);
        let prev = b.KX - 1;
        for (let pitch = low; pitch <= high; pitch++) {
            const key = b.piano.keys[pitch], mark = b.keyMark(pitch);
            check(key.x >= b.KX && key.x + key.w <= b.TEXT_RIGHT && key.centre > prev && key.centre === b.keyCentre(pitch),
                "key outside the fixed panel or out of order " + pitch);
            check(mark[0] >= key.x && mark[2] > 0 && mark[0] + mark[2] <= key.x + key.w, "bad key mark for " + pitch);
            prev = key.centre;
        }
        for (let p = 0; p <= 127; p++) {
            const folded = b.foldIntoRange(p);
            check(folded >= low && folded <= high && folded % 12 === p % 12 && (p < low || p > high || p === folded),
                "pitch class or in-range pitch changed " + p);
        }
    };
    checkRange(48, 84);
    check(b.KEYBOARD_PRESETS.map(p => p[0]).join() === "12,13,25,32,37,49,61,73,76,85,88,97", "missing keyboard sizes");
    const pads = b.padRect(51).join();
    b.progress.done["start/0"] = 105;
    for (const [i, [size, low]] of b.KEYBOARD_PRESETS.entries()) {
        dev.click("keyboard");
        clickAt(b.presetRect(i));
        control("apply");
        checkRange(low, low + size - 1);
        check(b.padRect(51).join() === pads && b.padRect(52) === null, "controller size changed the pads");
        check(dev.run("layout('ВЕРСИЯ ' + VERSION).w + BUTTONS.keyboard[0] + BUTTONS.keyboard[2] <= PX + PW"), "keyboard covers version");
    }
    dev.click("keyboard");
    control("learn");
    dev.press([45, 54]);
    dev.release([45, 54]);
    control("apply");
    check(b.keyboardMenu.learning && b.keyboardMenu.tooShort, "an incomplete octave was accepted");
    dev.press([90]);
    dev.release([90]);
    dev.press([42]);
    dev.release([42]);
    check(b.keyboardMenu.learned && b.keyboardMenu.layout.low === 42 && b.keyboardMenu.layout.high === 90, "reversed black-key endpoints");
    control("cancel");
    checkRange(12, 108);
    dev.click("keyboard");
    control("learn");
    dev.press([42, 90]);
    dev.release([42, 90]);
    control("apply");
    checkRange(42, 90);
    check(b.phase === "intro" && b.held.length === 0 && b.mistakes === 0 && b.progress.points === 105, "learning changed lesson state");
    const restored = createTrainer(true);
    check(restored.run("LOW_NOTE === 42 && HIGH_NOTE === 90 && progress.done['start/0'] === 105"), "saved range or score lost");
    sibling.run("saveProgress()");
    check(sibling.run("LOW_NOTE === 42 && HIGH_NOTE === 90"), "a stale copy overwrote the learned keyboard");
    dev.click("keyboard");
    clickAt(b.KEYBOARD_CONTROLS.shifts[0]);
    clickAt(b.KEYBOARD_CONTROLS.shifts[2]);
    control("apply");
    checkRange(31, 79);
    restored.run("followOthers()");
    check(restored.run("LOW_NOTE === 31 && HIGH_NOTE === 79"), "copies did not share the range");
    dev.click("keyboard");
    control("learn");
    dev.press([0, 127]);
    dev.release([0, 127]);
    for (const shift of b.KEYBOARD_CONTROLS.shifts) clickAt(shift);
    control("apply");
    checkRange(0, 127);
    for (const bad of [{low: 12, high: 16}, {low: -1, high: 88}, {low: 1.5, high: 73}, {low: 0, high: 128}, null]) {
        b.useKeyboard(bad);
        checkRange(0, 127);
    }
    b.useKeyboard({low: 48, high: 72});
    for (const step of [b.chordStep("Am", true), b.holdStep("Am", "E", false, true), b.holdStep("C", "G", true, true), b.noteStep("B3+B4")]) {
        const original = step.show.join();
        b.held = b.keyboardVoicing(step).slice().sort((a, b2) => a - b2);
        check(b.held[0] >= 48 && b.held[b.held.length - 1] <= 72 && b.matchStep(step) === 1 && step.show.join() === original,
            "compact voicing unplayable or changed playback " + original);
    }
    b.held = [];
    b.useKeyboard({low: 60, high: 72});
    check(b.keyboardVoicing(b.noteStep("G4+D5")) === null, "an impossible interval was shown upside down");
    dev.click("free");
    b.useKeyboard({low: 48, high: 72});
    dev.run("jam.tonic = 9; jam.mood = 0; progress.coach = COACH.map(function(c){return c[0];}).indexOf('bass'); coachReset();");
    const goal = b.coachTargets(), task = b.progress.coach;
    check(goal.length >= 3 && goal.every(p => p >= 48 && p <= 72), "coach bass keys off the short keyboard");
    dev.press(goal);
    dev.ticks(1);
    check(b.progress.coach > task, "coach rejected its own compact bass shape");
    dev.release(goal);
    dev.click("free");
    dev.click("compositions");
    dev.click("keyboard");
    const zoom = b.ribbonZoom;
    b.onwheel(b.INTRO_RIBBON[0]+5, b.INTRO_RIBBON[1]+5, 0, 1);
    check(b.ribbonZoom === zoom, "settings scrolled the ribbon underneath");
    control("cancel");
    check(b.inCompositions() && !b.keyboardMenu && !dev.astray, "keyboard setup did not return to a clean layout " + dev.astray);
    for (const name of Object.keys(files)) delete files[name];
}

const trainer = createTrainer(true);
const run = trainer.run;

// The trainer names its version on the panel, and it fits beside the stage.
check(/^\d+\.\d+\.\d+$/.test(run("VERSION")), "the version should look like 1.2.3, got " + run("VERSION"));
check(run("layout('ВЕРСИЯ ' + VERSION).w") <= run("PW"), "the version label is wider than the panel");

// What the lessons ask of Ableton: every check must be known to the trainer,
// and a knob step must come after a step that puts its device in place.
const liveSteps = run(`LESSONS.map(function (item) {
    return { id: item.id, checks: buildSteps(item).filter(function (s) { return s.live; }).map(function (s) { return s.live; }) };
})`);
for (const item of liveSteps) {
    let devicesSoFar = 0;
    for (const spec of item.checks) {
        const parts = spec.split(":");
        check(run("typeof LIVE_CHECKS['" + parts[0] + "']") === "function", item.id + " uses an unknown check " + spec);
        if (/[dD]evice$/.test(parts[0])) {
            devicesSoFar++;
        }
        if (parts[0] === "voice" || parts[0] === "setting") {
            check(devicesSoFar > 0, item.id + " asks for a setting before any step asks for the device: " + spec);
        }
        if (/[kK]nob$/.test(parts[0])) {
            check(parts.length === 4, item.id + ": a knob check needs device, knob and direction: " + spec);
            check(devicesSoFar > 0, item.id + " turns a knob before any step asks for the device: " + spec);
            for (const cls of parts[1].split(",")) {
                KNOBS[cls] = KNOBS[cls] || [];
                if (KNOBS[cls].indexOf(knobName(parts[2])) < 0) {
                    KNOBS[cls].push(knobName(parts[2]));
                }
            }
        }
    }
}

// A knob the lessons ask for must be one Ableton really has. Its own tables
// (live_parameters.json, made by live_parameters.py) list the knobs of every
// device by name; a step passes if one of its devices has one of its knobs.
// Where the trainer's self-check has seen a device in a real Ableton
// (live_parameters_seen.json), only that list counts: it is Ableton's own.
const REAL_KNOBS = JSON.parse(fs.readFileSync(path.join(__dirname, "live_parameters.json"), "utf8"));
Object.assign(REAL_KNOBS, JSON.parse(fs.readFileSync(path.join(__dirname, "live_parameters_seen.json"), "utf8")));
function realKnob(classes, wanted) {
    return classes.split(",").some((cls) => (REAL_KNOBS[cls] || []).some((name) =>
        (wanted.charAt(0) === "^" ? new RegExp(wanted).test(name) : wanted.split(",").indexOf(name) >= 0)));
}
const unreal = [];
for (const item of liveSteps) {
    for (const spec of item.checks) {
        const parts = spec.split(":");
        if (/[kK]nob$/.test(parts[0]) && !realKnob(parts[1], parts[2])) {
            unreal.push(item.id + " " + parts[1] + " / " + parts[2]);
        }
    }
}
for (const task of run("DRIFT_TASKS.map(function (task) { return task[0]; })")) {
    if (!realKnob("Drift", task)) {
        unreal.push("training Drift / " + task);
    }
}
for (const [classes, name] of run("FX_TASKS.map(function (task) { return [task[0], task[1]]; })")) {
    if (!realKnob(classes, name)) {
        unreal.push("training " + classes + " / " + name);
    }
}
check(unreal.length === 0, "knobs Ableton does not have: " + unreal.slice(0, 8).join("; "));

// Training lessons draw their knob tasks from pools: the fake devices need
// every knob a pool can ask for, not only the ones of the first exercise.
for (const name of run("DRIFT_TASKS.map(function (task) { return task[0]; })")) {
    KNOBS.Drift = KNOBS.Drift || [];
    if (KNOBS.Drift.indexOf(name) < 0) {
        KNOBS.Drift.push(name);
    }
}
for (const [classes, name] of run("FX_TASKS.map(function (task) { return [task[0], task[1]]; })")) {
    for (const cls of classes.split(",")) {
        KNOBS[cls] = KNOBS[cls] || [];
        if (KNOBS[cls].indexOf(name) < 0) {
            KNOBS[cls].push(name);
        }
    }
}

// A training lesson is a new exercise every time, and whatever it comes up
// with has to be playable, readable and printable.
const drills = run("LESSONS.filter(function (item) { return !!item.gen; }).map(function (item) { return item.id; })");
check(drills.length >= 10, "expected the training stage, found " + drills.length + " training lessons");
run("drillSeed = 20261117;");
const drillTrouble = run(`(function () {
    var wide = TEXT_RIGHT - KX, bad = [], kinds = {};
    for (var i = 0; i < LESSONS.length; i++) {
        var item = LESSONS[i];
        if (!item.gen) { continue; }
        var seen = {};
        for (var round = 0; round < 40; round++) {
            renew(item);
            var list = buildSteps(item);
            if (list.length < 5) { bad.push(item.id + " made only " + list.length + " steps"); }
            if (wrap("КАК: " + item.hint, wide).length > 2) { bad.push(item.id + " hint too long: " + item.hint); }
            var texts = [item.hint];
            for (var k = 0; k < list.length; k++) {
                if (list[k].text && wrap(list[k].text, wide).length > 5) { bad.push(item.id + " step text too long: " + list[k].text); }
                texts.push(list[k].label, list[k].sub || "", list[k].sub2 || "", list[k].text || "");
            }
            for (var t = 0; t < texts.length; t++) {
                for (var c = 0; c < texts[t].length; c++) {
                    var ch = texts[t].charAt(c);
                    if (ch !== " " && !GLYPHS[ch] && !GLYPHS[ch.toUpperCase()]) { bad.push(item.id + " has no glyph for " + ch); }
                }
            }
            seen[JSON.stringify(item.data)] = true;
        }
        var different = 0;
        for (var key in seen) { different++; }
        if (different < 5) { bad.push(item.id + " repeats itself: " + different + " exercises in 40 runs"); }
    }
    return bad.slice(0, 5).join("; ");
}())`);
check(drillTrouble === "", "training lessons: " + drillTrouble);

// Everything printed in a fixed area has to fit into it.
const overflow = run(`(function () {
    var wide = TEXT_RIGHT - KX, bad = [];
    function fits(text, width, lines, what) {
        if (text && wrap(text, width).length > lines) { bad.push(what + " (" + wrap(text, width).length + " lines)"); }
    }
    for (var i = 0; i < LESSONS.length; i++) {
        var item = LESSONS[i];
        fits("ЗАЧЕМ: " + item.why, wide, 3, item.id + " why");
        fits("КАК: " + item.hint, wide, 2, item.id + " hint");
        fits(item.task, wide, 5, item.id + " task");
        fits(item.title, PW, 2, item.id + " title");
        var list = buildSteps(item);
        for (var k = 0; k < list.length; k++) { fits(list[k].text, wide, 5, item.id + " step " + (k + 1)); }
    }
    return bad.join("; ");
}())`);
check(overflow === "", "text does not fit: " + overflow);

// A fresh player: nothing earned, the tour is offered, the next stage is shut.
check(run("current.id") === "start/0" && run("phase") === "intro", "should begin on the tour");
check(run("progress.points") === 0, "should begin with no points");
check(run("groupOpen(1)") === false, "stage 2 must be locked at the start");
run("selectLesson(GROUPS[1].lessons[0])");
check(run("phase") === "locked", "a lesson of a locked stage must be locked");
trainer.box.paint();
trainer.click("main");
trainer.press([60]);
trainer.releaseAll();
check(run("phase") === "locked", "a locked lesson must not start");
run("selectLesson(GROUPS[0].lessons[0])");

// A key press on the title card starts the lesson.
trainer.press([62]);
check(run("phase") === "run" && run("step") === 0, "a key press should start the lesson");
trainer.releaseAll();

// Every stage in order, every lesson in order. Reaching each stage with the
// points earned so far proves the unlock thresholds can be met.
const groups = run("GROUPS.map(function (g) { return { id: g.id, need: g.need, lessons: g.lessons.map(function (l) { return { id: l.id, kind: l.kind }; }) }; })");
let played = 0;
for (const group of groups) {
    check(run("progress.points") >= group.need, "stage " + group.id + " needs " + group.need + " points but only " + run("progress.points") + " can be earned before it");
    for (const item of group.lessons) {
        if (item.kind === "free") {
            continue;
        }
        const reward = playLesson(trainer, item.id, played % 2 === 0);
        check(reward.gain > 0, item.id + " gave no points");
        check(run("progress.done['" + item.id + "']") === reward.total, item.id + " was not recorded");
        played++;
    }
}

// The thresholds must also be reachable without the pads (no drum stages, no
// beat lessons) and without any bonus, by a player who makes mistakes everywhere.
const base = run(`GROUPS.map(function (g) {
    var sum = 0;
    for (var i = 0; i < g.lessons.length; i++) {
        var kind = g.lessons[i].kind;
        if (kind !== 'free' && kind !== 'drums') { sum += g.lessons[i].pts || Math.max(50, buildSteps(g.lessons[i]).length * 10); }
    }
    return { id: g.id, need: g.need, sum: sum, pads: g.id === 'drums' || !!g.pads };
})`);
let earned = 0;
for (const group of base) {
    check(earned >= group.need, "without bonuses and pads stage " + group.id + " (" + group.need + ") is out of reach: " + earned);
    if (!group.pads) {
        earned += group.sum;
    }
}

// One press of the mouse turns one page, whatever Max makes of it.
// (This player gets points out of thin air, so the shared disk is put back after.)
const diskBeforeClicks = Object.assign({}, files);
const clicker = createTrainer(true);
clicker.run("progress.done = { 'start/0': 9000 }; recount(); selectLesson(GROUPS.filter(function (g) { return g.id === 'chords'; })[0].lessons[0]);");
const arrow = clicker.run("BUTTONS.next").slice(0, 2).map((v) => v + 3);
const page = () => clicker.run("current.index");
// A press that reaches Max as a double click (a bouncing button, a twitching
// finger) is one page, however the double click is reported.
for (const [way, gap] of [["max9", 140], ["swapped", 140], ["old", 140], ["max9", 12], ["swapped", 12], ["old", 12]]) {
    const from = page();
    clicker.doubleClick("next", way, gap);
    check(page() === from + 1, "a double click on the arrow turned " + (page() - from) + " pages (" + way + ", " + gap + " ms)");
    clicker.doubleClick("prev", way, gap);
    check(page() === from, "a double click back turned " + (from - page()) + " pages (" + way + ", " + gap + " ms)");
}
// Two unhurried clicks are two pages. Max reports the second of them once
// more, as a double click, and that twin may come late, after a repaint.
for (const twinDelay of [1, 20, 60, 140]) {
    const from = page();
    clicker.click("next");
    clicker.time += 300;
    clicker.box.onclick(arrow[0], arrow[1]);
    clicker.time += twinDelay;
    clicker.box.ondblclick(arrow[0], arrow[1]);
    check(page() === from + 2, "two clicks 300 ms apart turned " + (page() - from) + " pages (twin " + twinDelay + " ms late)");
    clicker.click("prev");
    clicker.click("prev");
}
// Clicks that arrive in one go, a few milliseconds apart, are one press.
const burstFrom = page();
clicker.time += 500;
for (let i = 0; i < 4; i++) {
    trainerClickFast(clicker, "next");
}
check(page() === burstFrom + 1, "four clicks in one burst turned " + (page() - burstFrom) + " pages");
// Quick deliberate clicks, five a second, all count.
const quickFrom = page();
for (let i = 0; i < 4; i++) {
    clicker.time += 200;
    clicker.box.onclick(arrow[0], arrow[1]);
}
check(page() === quickFrom + 4, "four clicks 200 ms apart turned " + (page() - quickFrom) + " pages");
// The stage arrows behave the same.
const stageBefore = clicker.run("current.group");
clicker.doubleClick("groupNext", "max9");
check(clicker.run("current.group") === stageBefore + 1, "a double click on the stage arrow turned " + (clicker.run("current.group") - stageBefore) + " stages");
clicker.doubleClick("groupPrev", "max9");
check(clicker.run("current.group") === stageBefore, "a double click on the stage arrow did not come back");
// Turning pages does not wait for the disk: the place is written once the
// player has stopped, half a second later.
const savedPlace = () => JSON.parse(files[SAVE_DIR + "smk_trainer_progress.json"]).last;
clicker.ticks(8);
const restingAt = savedPlace();
check(restingAt === clicker.run("current.id"), "the place was not saved after the player stopped: " + restingAt);
clicker.click("next");
clicker.click("next");
check(savedPlace() === restingAt, "a page turn wrote to the disk at once");
clicker.ticks(8);
check(savedPlace() === clicker.run("current.id") && savedPlace() !== restingAt, "the new place was not saved half a second later");
// The big button changes its meaning when pressed. A double click on START
// starts the lesson and must not also confirm its first step...
clicker.run("selectLesson(LESSONS.filter(function (l) { return l.id === 'novice/7'; })[0])");
clicker.doubleClick("main", false);
check(clicker.run("phase") === "run" && clicker.run("step") === 0, "a double click on START skipped a step: phase " + clicker.run("phase") + ", step " + clicker.run("step"));
// ...a double click on DONE confirms one step, not two...
clicker.doubleClick("main", false);
check(clicker.run("step") === 1, "a double click on DONE confirmed " + clicker.run("step") + " steps");
// ...and a double click on NEXT opens the next lesson without starting it.
clicker.click("main");
clicker.click("main");
check(clicker.run("phase") === "done", "the mission should be finished, got " + clicker.run("phase"));
const finished = clicker.run("current.id");
clicker.doubleClick("main", false);
check(clicker.run("current.id") !== finished && clicker.run("phase") === "intro", "a double click on NEXT went past the title card: " + clicker.run("phase"));
// Restart twice in a row is one restart.
clicker.click("main");
clicker.doubleClick("restart", false);
check(clicker.run("phase") === "run" && clicker.run("step") === 0, "a double click on RESTART broke the lesson");
for (const name of Object.keys(files)) {
    delete files[name];
}
Object.assign(files, diskBeforeClicks);

// Courses: forty lessons of one kind each, always the same lessons.
const courses = run("GROUPS.filter(function (g) { return g.course; }).map(function (g) { return { id: g.id, size: g.lessons.length, data: JSON.stringify(g.lessons.map(function (l) { return [l.title, l.data]; })) }; })");
// The panel, stage and compositions rail keep their gaps at the old device width.
check(run("W === 986 && PX === TEXT_RIGHT + 12 && SX === PX + PW + 8"), "the wheel, keys and panel do not fit the original device width");
check(run("(function () { var rail = BUTTONS.compositions; return rail[0] === SX + SW + 6 && rail[0] + rail[2] + 5 === W && rail[1] === SY && rail[3] === SH; }())"),
    "the compositions rail does not fit beside the stage or align with its height");
check(run("TEXT_RIGHT - KX") >= 460, "the strip of text under the keys should be 460 wide or more, got " + run("TEXT_RIGHT - KX"));
check(courses.length >= 22, "expected a course for every kind of lesson, found " + courses.length);
const twin = createTrainer(true);
for (const item of courses) {
    check(item.size >= 30 && item.size <= 40, item.id + " has " + item.size + " lessons");
    const again = twin.run("JSON.stringify(GROUPS.filter(function (g) { return g.id === '" + item.id + "'; })[0].lessons.map(function (l) { return [l.title, l.data]; }))");
    check(again === item.data, item.id + " is not the same course in another trainer");
    const distinct = new Set(JSON.parse(item.data).map((pair) => JSON.stringify(pair[1])));
    check(distinct.size >= item.size - 2, item.id + " repeats lessons: " + distinct.size + " different out of " + item.size);
}

// One path: stages and courses stand in one row, in the order of PATH, no
// two of them share a name, and the points a stage asks for never go down.
const row = run("GROUPS.map(function (g) { return { id: g.id, title: g.title, need: g.need }; })");
check(JSON.stringify(row.map((g) => g.id)) === JSON.stringify(run("PATH")), "the row of stages is not the path: " + row.map((g) => g.id).join(" "));
check(new Set(row.map((g) => g.title)).size === row.length, "two stages share a name");
for (let i = 1; i < row.length; i++) {
    check(row[i].need >= row[i - 1].need, row[i].id + " opens earlier (" + row[i].need + ") than " + row[i - 1].id + " before it");
}
check(run("typeof BUTTONS.shelf") === "undefined" && run("typeof switchShelf") === "undefined", "the switch between stages and courses is still there");
check(run("layout('ПУТЬ: ' + pathTotal + ' ИЗ ' + pathTotal + ' УРОКОВ').w") <= run("PW"), "the path line is wider than the panel");
check(run("pathTotal") === run("LESSONS.length") && run("LESSONS.filter(function (l) { return l.kind === 'free'; }).length") === 0, "free play is a mode, not a lesson: the path should count every lesson");

// The stage arrows walk the whole row, from the first stage to the last...
const walker = createTrainer(true);
const diskBeforeWalk = Object.assign({}, files);
walker.run("progress.done = { 'start/0': 9000 }; recount();");
check(walker.run("pathDone") === 1, "one finished lesson should count as one on the path, got " + walker.run("pathDone"));
walker.run("selectLesson(LESSONS.filter(function (l) { return l.id === 'chords/3'; })[0]);");
const visited = new Set();
for (let i = 0; i < row.length + 3; i++) {
    walker.click("groupPrev");
}
check(walker.run("current.group") === 0, "the stage arrow should stop at the first stage");
for (let i = 0; i < row.length + 3; i++) {
    visited.add(walker.run("GROUPS[current.group].id"));
    walker.click("groupNext");
}
check(visited.size === row.length && walker.run("current.group") === row.length - 1, "the stage arrow visited " + visited.size + " stages of " + row.length);
// ...and NEXT leads from the last lesson of a stage into the stage after it,
// whether that one is a course or not.
for (const [from, to] of [["novice", "c-notes"], ["c-notes", "drill"], ["drill", "melody"], ["melody", "ownmelody"], ["ownmelody", "c-black"], ["studio", "c-seq"], ["c-seq", "c-inv"]]) {
    walker.run("selectLesson(GROUPS.filter(function (g) { return g.id === '" + from + "'; })[0].lessons.slice(-1)[0])");
    check(walker.run("nextLesson().id") === to + "/0", "after " + from + " the path should go on to " + to + ", got " + walker.run("nextLesson() && nextLesson().id"));
}
walker.run("selectLesson(GROUPS[GROUPS.length - 1].lessons.slice(-1)[0])");
check(walker.run("nextLesson()") === null && walker.run("nextStageNeeds()") === 0, "the last lesson of the path should have nothing after it");
for (const name of Object.keys(files)) {
    delete files[name];
}
Object.assign(files, diskBeforeWalk);

// A player short of points is told how many the next stage waits for.
// (This one starts from an empty disk: nobody has earned anything yet.)
for (const name of Object.keys(files)) {
    delete files[name];
}
const short = createTrainer(true);
short.run("progress.done = { 'start/0': 150 }; recount(); selectLesson(GROUPS.filter(function (g) { return g.id === 'ownmelody'; })[0].lessons.slice(-1)[0]);");
check(short.run("nextLesson()") === null && short.run("nextStageNeeds()") === 50, "the next stage should be 50 points away, got " + short.run("nextStageNeeds()"));
for (const name of Object.keys(files)) {
    delete files[name];
}
Object.assign(files, diskBeforeWalk);
// A shelf stage offers all its lessons at once; an ordinary one goes in order.
const beginner = createTrainer(true);
beginner.run("progress.done = { 'start/0': 2000 }; recount();");
check(beginner.run("lessonOpen(GROUPS.filter(function (g) { return g.id === 'dance'; })[0].lessons[5])") === true, "a shelf lesson should be open without the ones before it");
check(beginner.run("lessonOpen(GROUPS.filter(function (g) { return g.id === 'synth'; })[0].lessons[5])") === false, "an ordinary stage must keep its order");
check(beginner.run("lessonOpen(GROUPS.filter(function (g) { return g.id === 'c-masters'; })[0].lessons[30])") === true, "the four artists of the masters course should be open in any order");

// A knob that the device does not have never passes and is not searched for
// again and again; the confirm button stays.
trainer.live = freshLive();
trainer.devices = freshDevices();
trainer.devices[OWN].push({ cls: "Drift", params: [{ name: "Device On", original_name: "Device On", min: 0, max: 1, value: 1 }], chains: [] });
run("selectLesson(LESSONS.filter(function (l) { return l.id === 'synth/1'; })[0])");
trainer.click("main");
trainer.ticks(20);
check(run("step") === 1, "the device step should pass when Drift is already there, got step " + run("step"));
trainer.ticks(40);
check(run("step") === 1 && run("mainAction()") === "ГОТОВО", "a missing knob must leave the step waiting with a confirm button");
check(run("knobWatch.until") > run("clock"), "a device without the knob is being searched on every check");

// What one trainer earns, another one sees as soon as it moves to a lesson.
const keysTrainer = createTrainer(true);
const padsTrainer = createTrainer(true);
const before = padsTrainer.run("progress.points");
playLesson(keysTrainer, "synth/11", false);
padsTrainer.run("selectLesson(LESSONS[2])");
check(padsTrainer.run("progress.points") === keysTrainer.run("progress.points") && padsTrainer.run("progress.points") >= before,
      "the second trainer did not pick up the points of the first");

// Replaying a lesson pays only for beating the old score.
const again = playLesson(trainer, "novice/1", true);
check(again.gain === 0, "a worse replay must not pay again");

// A training lesson is different: every further run brings a new exercise and
// a small fixed reward, and the count of runs is kept.
for (const id of drills) {
    const pointsBefore = run("progress.points");
    const firstData = run("JSON.stringify(current.data)");
    for (let round = 1; round <= 3; round++) {
        const reward = playLesson(trainer, id, round === 2);
        check(reward.gain >= run("REPEAT_PAY"), id + " run " + round + " paid " + reward.gain);
        check(run("progress.reps['" + id + "']") === round, id + " counted " + run("progress.reps['" + id + "']") + " repeats after " + round);
    }
    check(run("progress.points") >= pointsBefore + 3 * run("REPEAT_PAY"), id + " repeats were not added to the points");
    check(firstData !== undefined, id + " has no exercise");
}
check(JSON.parse(files[SAVE_DIR + "smk_trainer_progress.json"]).reps[drills[0]] === 3, "repeats were not saved");

// The save file: a second trainer sees the same points and the same place.
const saved = JSON.parse(files[SAVE_DIR + "smk_trainer_progress.json"]);
check(saved.points === run("progress.points") && saved.points > 5000, "points were not saved");
const second = createTrainer(true);
check(second.run("progress.points") === saved.points, "the second trainer did not load the points");
check(second.run("groupOpen(GROUPS.length - 1)") === true, "the last stage should be open after everything");

// Without the Live API a mission still works through the confirm button.
for (const name of Object.keys(files)) {
    delete files[name];
}
const offline = createTrainer(false);
offline.click("main");
check(offline.run("phase") === "run", "tour did not start offline");
while (offline.run("phase") === "run") {
    const s = offline.run("currentStep()");
    if (s.live) {
        offline.ticks(6);
        check(offline.run("mainAction()") === "ГОТОВО", "no confirm button for an Ableton step");
        offline.click("main");
    } else {
        solveStep(offline);
    }
}
check(offline.run("phase") === "done", "tour did not finish offline");

// ------------------------------------------------------------- free play

// Free play is a mode behind a button, not a lesson of the path. Entering it
// leaves the place on the path alone, and leaving it comes back there.
const diskBeforeJam = Object.assign({}, files);
const jammer = createTrainer(true);
jammer.run("selectLesson(LESSONS.filter(function (l) { return l.id === 'novice/2'; })[0])");
jammer.click("free");
check(jammer.run("inJam()") === true && jammer.run("phase") === "run", "the button should open free play");
check(jammer.run("progress.last") === "novice/2", "free play must not move the place on the path");
// A double click on the button is one press: out, and not straight back in.
jammer.doubleClick("free", "max9");
check(jammer.run("inJam()") === false && jammer.run("current.id") === "novice/2", "a double click on the button should leave free play once, got " + jammer.run("current.id"));
jammer.click("free");
check(jammer.run("inJam()") === true, "the button should open free play again");

// The upper arrows go through the styles and come round; each style brings
// its own mood and tonic, and has a scenery of its own.
const styleIds = jammer.run("STYLES.map(function (s) { return s.id; })");
check(styleIds.length >= 51, "expected the styles of every decade, found " + styleIds.length);
check(run("Object.keys(SCENES).sort().join()") === styleIds.slice().sort().join(), "every style needs a scenery of its own, and every scenery a style");
const seenStyles = new Set();
for (let i = 0; i < styleIds.length; i++) {
    seenStyles.add(jammer.run("STYLES[jam.style].id"));
    check(jammer.run("jam.mood === STYLES[jam.style].mood && jam.tonic === STYLES[jam.style].tonic"), "a style should bring its own mood and tonic");
    // the stage at every level of liveliness, a few frames of each
    for (let level = 0; level <= 3; level++) {
        jammer.run("vibe = " + [0, 0.45, 0.7, 0.97][level] + "; lastOn = clock + 100; updateMood();");
        check(jammer.run("mood") === level, "the stage should be at level " + level + ", got " + jammer.run("mood"));
        jammer.ticks(3);
    }
    jammer.run("vibe = 0; updateMood();");
    jammer.click("groupNext");
}
check(seenStyles.size === styleIds.length && jammer.run("jam.style") === 0, "the style arrow should visit every style and come round");
check(jammer.astray === undefined, "a scenery drew outside the stage: rectangle " + jammer.astray);

// Every style has two dancers of its own and a dance of its own: no two
// styles share a dance, no two dancers look alike.
const troupeTrouble = jammer.run(`(function () {
    var bad = [], dances = {}, looks = {};
    for (var s = 0; s < STYLES.length; s++) {
        var id = STYLES[s].id, troupe = TROUPES[id];
        if (!troupe) { bad.push(id + " has no dancers"); continue; }
        if (troupe.cast.length !== 2) { bad.push(id + " needs two dancers"); }
        var names = troupe.dance[6].split(" ");
        for (var i = 0; i < names.length; i++) {
            if (!POSES[names[i]] || POSES[names[i]].length !== 13) { bad.push(id + " dances an unknown pose " + names[i]); }
        }
        if (names.length < 6) { bad.push(id + " has a dance of only " + names.length + " poses"); }
        if (dances[troupe.dance[6]]) { bad.push(id + " dances like " + dances[troupe.dance[6]]); }
        dances[troupe.dance[6]] = id;
        for (var c = 0; c < troupe.cast.length; c++) {
            var key = JSON.stringify(troupe.cast[c]);
            if (looks[key]) { bad.push(id + " has a dancer who looks like one of " + looks[key]); }
            looks[key] = id;
        }
    }
    for (var extra in TROUPES) { if (!SCENES[extra]) { bad.push("dancers without a style: " + extra); } }
    for (var name in POSES) { if (POSES[name].length !== 13) { bad.push("the pose " + name + " has " + POSES[name].length + " numbers"); } }
    return bad.slice(0, 6).join("; ");
}())`);
check(troupeTrouble === "", "dancers: " + troupeTrouble);

// The dancers keep the beat. Left alone they count at the tempo of the
// style; a note of the player lands them on a half beat; while Ableton plays
// they follow its song and dance although nobody touches the keys.
const dancer = createTrainer(true);
dancer.run("enterJam()");
const countBefore = dancer.run("dance.phase");
dancer.ticks(12);
check(dancer.run("dance.phase") > countBefore, "the count of the dance should run on its own");
check(dancer.run("danceShare()") < 0.3, "with nobody playing the dancers should only mark the dance");
dancer.time += 300;
dancer.press([60]);
dancer.release([60]);
check(dancer.run("dance.phase * 2 === Math.round(dance.phase * 2)"), "a note should put the dancers on a half beat, got " + dancer.run("dance.phase"));
check(dancer.run("danceShare()") > 0.5, "a note should set the dancers moving");
dancer.ticks(40);
dancer.live["live_set"].is_playing = 1;
dancer.live["live_set"].current_song_time = 16.5;
dancer.live["live_set"].tempo = 120;
dancer.ticks(4);
check(dancer.run("dance.live") === true && Math.abs(dancer.run("dance.phase") - 16.5) < 1,
      "while Ableton plays the dancers should follow its song, got " + dancer.run("dance.phase"));
check(dancer.run("danceShare()") >= 0.8, "music from Ableton should set the dancers dancing");
dancer.live["live_set"].tempo = 174;
dancer.ticks(4);
check(Math.abs(dancer.run("dance.phase") - 8.25) < 1, "a very fast song should be danced at half its speed, got " + dancer.run("dance.phase"));
dancer.live["live_set"].is_playing = 0;
dancer.live["live_set"].tempo = 120;
dancer.ticks(4);
check(dancer.run("dance.live") === false, "the dancers should leave the song when Ableton stops");
// The pose changes from beat to beat; the second dancer of a mirrored dance
// is the mirror of the first; bad playing makes both cover their ears.
check(dancer.run("JSON.stringify(dancePose(TROUPES.house, 0, false)) !== JSON.stringify(dancePose(TROUPES.house, 1, false))"), "the dance should move on with the beat");
check(dancer.run("JSON.stringify(dancePose(TROUPES.house, 2, true)) === JSON.stringify(mirrored(dancePose(TROUPES.house, 2, false)))"), "the second dancer should mirror the first");
dancer.run("mood = -1;");
check(dancer.run("troupePose(TROUPES.house, false, 0).pose[4]") < 0, "bad playing should send the hands to the ears");
// Every pair of dancers at every mood of the stage, through its whole dance.
for (const id of styleIds) {
    dancer.run("while (STYLES[jam.style].id !== '" + id + "') { jamStyle(1); }");
    for (const level of [-2, -1, 0, 1, 2, 3]) {
        for (let pose = 0; pose < 8; pose++) {
            dancer.run("mood = " + level + "; dance.phase = " + (pose + 0.3) + " * TROUPES['" + id + "'].dance[0];");
            dancer.box.paint();
        }
    }
}
check(dancer.astray === undefined, "a dancer was drawn outside the stage: rectangle " + dancer.astray);
dancer.run("mood = 0; vibe = 0;");

// The moods: each is a scale of its own, its home chord stays inside the
// scale, and the note that colours it belongs to it.
const moodTrouble = jammer.run(`(function () {
    var bad = [], seen = {}, keep = [jam.mood, jam.tonic];
    for (var m = 0; m < MOODS.length; m++) {
        var mood = MOODS[m];
        jam.mood = m;
        jam.tonic = 0;
        var home = jamDegreeChord(0);
        if (!home) { bad.push(mood[0] + " has no home chord"); }
        for (var k = 0; home && k < home.pcs.length; k++) {
            if (mood[3].indexOf(home.pcs[k]) < 0) { bad.push("the home chord of " + mood[0] + " leaves its scale"); }
        }
        if (seen[mood[3].join()]) { bad.push(mood[0] + " is the scale of " + seen[mood[3].join()]); }
        seen[mood[3].join()] = mood[0];
        if (mood[4] >= 0 && mood[3].indexOf(mood[4]) < 0) { bad.push("the colour of " + mood[0] + " is outside its scale"); }
        if (mood[5] && mood[5].length !== 7) { bad.push(mood[0] + " builds chords from a scale that has not seven notes"); }
    }
    jam.mood = keep[0];
    jam.tonic = keep[1];
    return bad.join("; ");
}())`);
check(moodTrouble === "", "moods: " + moodTrouble);
check(jammer.run("MOODS.length") >= 18, "expected the moods of place and time too, found " + jammer.run("MOODS.length"));
const moodCount = jammer.run("MOODS.length");
for (let i = 0; i < moodCount; i++) {
    jammer.click("next");
    jammer.box.paint();
}
check(jammer.run("jam.mood") === jammer.run("STYLES[0].mood"), "the mood arrow should come round");
jammer.click("prev");
check(jammer.run("jam.mood") === (jammer.run("STYLES[0].mood") + moodCount - 1) % moodCount, "the mood arrow should step back");
jammer.click("next");

// A note of the outer ring becomes the tonic; a chord of the inner ring is
// only played.
jammer.clickWheel(0, 3);
check(jammer.run("jam.tonic") === 9, "a click on A of the wheel should make A the tonic, got " + jammer.run("jam.tonic"));
check(jammer.sent.some((message) => message[2] > 0), "the click should let the home chord sound");
jammer.box.stopPreview();
jammer.clickWheel(1, 0);
check(jammer.run("jam.tonic") === 9, "a click on a chord of the wheel must not move the tonic");
jammer.box.stopPreview();
jammer.click("main");
check(jammer.run("previewNotes.length") === 1, "the scale should start to play, one note at a time");
jammer.box.stopPreview();

// The notes of a mood: those of the chord under the melody, the one that
// colours the mood, the rest of the scale, and the ones outside.
jammer.run("while (STYLES[jam.style].id !== 'trance') { jamStyle(1); }");
check(jammer.run("[0,1,2,3,4,5,6,7,8,9,10,11].map(function (pc) { return noteTier(pc, jamHarmony()); }).join('')") === "301032010301",
      "A minor over its home chord: " + jammer.run("[0,1,2,3,4,5,6,7,8,9,10,11].map(function (pc) { return noteTier(pc, jamHarmony()); }).join('')"));
// The advice follows the melody. (The notes come a third of a second apart.)
function melody(t, pitches) {
    for (const pitch of pitches) {
        t.time += 300;
        t.press([pitch]);
        t.release([pitch]);
    }
    t.box.paint();
    check(t.run("layout(jamView.text).w") <= t.run("TEXT_RIGHT - KX"), "the advice does not fit its line: " + t.run("jamView.text"));
    return t.run("jamView.text");
}

check(/^НАЧНИ С ОПОРНОЙ/.test(jammer.run("jamLook().text")), "before the first note the advice should name the notes to lean on");
check(/^ОПОРА/.test(melody(jammer, [69])), "A over A minor is a note to lean on");
check(/^ПРОХОДЯЩАЯ/.test(melody(jammer, [71])), "B over A minor is a passing note");
check(/МИМО ЛАДА/.test(melody(jammer, [66])), "F sharp is outside A minor");
check(/ПОСЛЕ СКАЧКА/.test(melody(jammer, [77])), "a leap of an octave should be answered by a step back");
check(/^ОПОРА/.test(melody(jammer, [76])), "E over A minor is a note to lean on");
check(/КРАСКА/.test(melody(jammer, [77])), "F is the note that colours the minor");
check(/ДОЛГО БЕЗ ОПОРЫ/.test(melody(jammer, [74, 71, 74])), "three passing notes in a row ask for a landing");
check(jammer.run("jamView.next.length") > 0 && jammer.run("jamView.next.every(function (p) { return jamHarmony().indexOf(p % 12) >= 0; })"),
      "the landing should be a note of the chord");
// A chord under the melody changes what the melody leans on; a while after
// it is let go, the home chord is back.
const lineBefore = jammer.run("jamLine[jamLine.length - 1]");
jammer.time += 300;
jammer.press([53, 57, 60]);
check(jammer.run("jamHarmony().slice().sort().join()") === "0,5,9", "F major held: its notes should be the ones to lean on, got " + jammer.run("jamHarmony().join()"));
check(jammer.run("jamLine[jamLine.length - 1]") === lineBefore, "the first note of a chord was taken for a note of the melody");
check(jammer.run("noteTier(5, jamHarmony())") === 3, "F should be a note to lean on while F major sounds");
jammer.ticks(3);
jammer.releaseAll();
jammer.ticks(60);
check(jammer.run("jamHarmony().slice().sort().join()") === "0,4,9", "the home chord should be back after the chord was let go");

// Under the keys of free play stand two columns: the advice of the moment
// and the task of the coach. The advice follows what the player does.
// (Each of the trainers below starts with an empty save file.)
const diskBeforeCoach = Object.assign({}, files);
function wipeDisk() {
    for (const name of Object.keys(files)) {
        delete files[name];
    }
}
wipeDisk();
const pal = createTrainer(true);
pal.run("enterJam(); while (STYLES[jam.style].id !== 'classic') { jamStyle(1); } progress.coach = 5; coachReset(); styleAt = -1000; moodAt = -1000; taskAt = -1000;");
function adviceOf(t) {
    return t.run("bestAdvice().key");
}
pal.ticks(40);
check(/^next$/.test(adviceOf(pal)), "at rest, with nothing new, the advice is about the next step: " + adviceOf(pal));
// notes outside the scale: said at once
for (const pitch of [61, 63, 66]) {
    pal.time += 300;
    pal.press([pitch]);
    pal.release([pitch]);
    pal.ticks(1);
}
check(adviceOf(pal) === "sour", "three notes outside the scale should bring advice on the scale: " + adviceOf(pal));
pal.ticks(6);       // the advice is thought over twice a second
check(pal.run("counsel.key") === "sour" && /C D E F G A B/.test(pal.run("counsel.text")), "the advice should come at once and name the scale: " + pal.run("counsel.text"));
pal.box.paint();
check(/^МИМО ЛАДА:/.test(pal.run("jamHintText")), "the advice should stand under the keys: " + pal.run("jamHintText"));
pal.ticks(70);
check(pal.run("recentSour.length") === 0, "what was played a while ago is no reason for advice now");
// a melody that circles on two notes
for (const pitch of [60, 62, 60, 62, 60, 62, 60, 62]) {
    pal.time += 300;
    pal.press([pitch]);
    pal.release([pitch]);
    pal.ticks(1);
}
check(adviceOf(pal) === "stuck", "two notes over and over should bring advice to move on: " + adviceOf(pal));
// a real melody without a chord under it
for (const pitch of [60, 64, 67, 72, 69, 65, 62, 71, 67, 64]) {
    pal.time += 300;
    pal.press([pitch]);
    pal.release([pitch]);
    pal.ticks(1);
}
check(adviceOf(pal) === "nochords" && /аккорд C \(C E G\)/.test(pal.run("bestAdvice().text")), "a melody alone should bring advice on the left hand: " + adviceOf(pal) + " " + pal.run("bestAdvice().text"));
// the same chord again and again
for (let i = 0; i < 5; i++) {
    pal.time += 400;
    pal.press([60, 64, 67]);
    pal.ticks(1);
    pal.releaseAll();
    pal.ticks(1);
}
check(adviceOf(pal) === "samechord" && /F или G/.test(pal.run("bestAdvice().text")), "one chord over and over should bring advice to change it: " + adviceOf(pal) + " " + pal.run("bestAdvice().text"));
// at the top mood the advice says what the next rank still wants
pal.run("recentPcs = [0, 2, 4, 5, 7, 9]; recentPitches = [48, 60, 72]; sameChord = 0; recentSour = []; recentTrips = []; chordAt = clock; lastMelody = clock; mood = 3; lastOn = clock;");
check(adviceOf(pal) === "rank" && /Не хватает: /.test(pal.run("bestAdvice().text")), "at the top mood the advice should name what mastery still lacks: " + pal.run("bestAdvice().text"));
pal.run("mood = 0; vibe = 0;");
// at rest: a part that has just appeared in the Live Set, then the track that is selected
pal.ticks(80);
pal.run("project = { api: true, tempo: 90, has: { chords: true }, empty: { bass: true }, clips: 1, scenes: 1, arranged: 0, bars: 0, cues: 0, selectedPart: '' }; projectNews = { part: 'bass', at: clock }; looking.restAt = clock + 1000; taskAt = -1000; styleAt = -1000; moodAt = -1000;");
check(adviceOf(pal) === "sound-bass", "a part that has just appeared should bring its sound: " + adviceOf(pal));
pal.run("projectNews = { part: '', at: -1000 }; project.selectedPart = 'chords'; counselTurn = 0;");
check(adviceOf(pal) === "sound-chords", "the part of the selected track should bring its sound: " + adviceOf(pal));
// a click on the advice asks for another one; a click on the task explains the task
const adviceBefore = adviceOf(pal);
pal.time += 500;
pal.box.onclick(pal.run("KX + 60"), pal.run("KY + KEY_H + 24"));
check(adviceOf(pal) !== adviceBefore, "a click on the advice should bring another one");
pal.time += 500;
pal.box.onclick(pal.run("TASK_X + 20"), pal.run("KY + KEY_H + 24"));
check(/^task-/.test(adviceOf(pal)), "a click on the task should bring its reason: " + adviceOf(pal));
pal.box.paint();
// the advice does not change faster than it can be read, unless it is urgent
pal.run("taskShown = -1000; counselPinned = -1000; counsel = { key: 'next', head: 'x', text: 'y', colour: 0, since: clock, urgent: false }; styleAt = clock;");
pal.run("counselTick();");
check(pal.run("counsel.key") === "next", "advice that has just come up should stay for a while");
pal.run("counsel.since = clock - 80;");
pal.ticks(6);      // the advice is thought over twice a second
check(pal.run("counsel.key") === "style", "after a while the advice may change: " + pal.run("counsel.key"));
// The cursor on the advice holds it still, with corners drawn around it;
// when the cursor leaves, the advice moves on.
pal.box.onidle(pal.run("KX + 80"), pal.run("KY + KEY_H + 30"));
check(pal.run("overAdvice()") === true, "the cursor on the advice should be noticed");
const drawnBefore = pal.rectangles;
pal.box.paint();
const drawnHeld = pal.rectangles - drawnBefore;
pal.run("counsel.since = clock - 500; styleAt = -1000; moodAt = clock;");
for (const pitch of [61, 63, 66, 61]) {
    pal.time += 300;
    pal.press([pitch]);
    pal.release([pitch]);
    pal.ticks(1);
}
pal.ticks(100);
check(pal.run("counsel.key") === "style", "advice under the cursor must not change, not even for urgent news: " + pal.run("counsel.key"));
pal.box.onidle(pal.run("TASK_X + 20"), pal.run("KY + KEY_H + 30"));
check(pal.run("overAdvice()") === false, "the cursor on the task does not hold the advice");
pal.box.onidle(pal.run("KX + 80"), pal.run("KY + KEY_H + 30"));
pal.box.onidleout();
check(pal.run("overAdvice()") === false, "the cursor has left the device");
const drawnFrom = pal.rectangles;
pal.box.paint();
check(drawnHeld - (pal.rectangles - drawnFrom) >= 8, "the held advice should have eight strokes of corners around it");
pal.ticks(8);
check(pal.run("counsel.key") !== "style", "once the cursor is gone the advice should move on: " + pal.run("counsel.key"));
// a click on held advice still asks for another one
pal.box.onidle(pal.run("KX + 80"), pal.run("KY + KEY_H + 30"));
const heldKey = pal.run("counsel.key");
pal.time += 500;
pal.box.onclick(pal.run("KX + 80"), pal.run("KY + KEY_H + 30"));
pal.ticks(1);
check(pal.run("counsel.key") !== heldKey, "a click on held advice should still bring another one");
pal.box.onidleout();

// The coach of free play: tasks in the scale on the wheel, one after another.
// It lights the keys it wants, counts and pays.
wipeDisk();
const pupil = createTrainer(true);
pupil.run("enterJam(); while (STYLES[jam.style].id !== 'classic') { jamStyle(1); } progress.coach = 0; progress.jamPts = 0; recount(); coachReset();");
function strokes(t, pitches, velocity) {
    for (const pitch of pitches) {
        t.time += 300;
        if (velocity) {
            t.box.note(pitch, velocity);
            t.box.note(pitch, 0);
        } else {
            t.press([pitch]);
            t.release([pitch]);
        }
        t.ticks(1);
    }
}
function taskOf(t) {
    return t.run("coachTask()[0]");
}
pupil.box.paint();
check(taskOf(pupil) === "tonic" && pupil.run("jamView.goal.join()") === "60" && /C\.$/.test(pupil.run("coachText()")), "the first task is to find the tonic, and its key is lit: " + pupil.run("coachText()"));
strokes(pupil, [62]);
check(taskOf(pupil) === "tonic", "another note is not the tonic");
strokes(pupil, [72]);
check(taskOf(pupil) === "home" && pupil.run("progress.jamPts") === 5, "the tonic in any octave should do, and pay 5: " + pupil.run("progress.jamPts"));
strokes(pupil, [64, 64, 67]);
check(taskOf(pupil) === "home" && pupil.run("coachTargets().length") === 1, "two of three notes to lean on: one key should stay lit");
strokes(pupil, [60]);
check(taskOf(pupil) === "up", "the three notes of the home chord, in any order");
strokes(pupil, [60, 62, 64, 66]);
check(pupil.run("coach.count") === 0, "a wrong note should send the scale back to its start");
strokes(pupil, [60, 62, 64, 65, 67, 69, 71, 72]);
check(taskOf(pupil) === "down", "the scale up, note by note");
strokes(pupil, [72, 71, 69, 67, 65, 64, 62, 60]);
check(taskOf(pupil) === "chord", "the scale down");
pupil.time += 300;
pupil.press([60, 64, 67]);
pupil.ticks(2);
pupil.releaseAll();
check(taskOf(pupil) === "steady", "the home chord held");
strokes(pupil, [60, 62, 64, 62, 60, 62, 64, 62, 60, 62, 64, 62, 60, 62]);
check(taskOf(pupil) === "motif", "eight even strokes: " + taskOf(pupil));
strokes(pupil, [64, 67, 65, 64, 67, 65]);
check(taskOf(pupil) === "landing", "a motif of three notes and its repeat");
strokes(pupil, [64, 65, 67, 64, 62, 60]);
pupil.ticks(14);
check(taskOf(pupil) === "thirds", "a phrase that lands on the tonic and rests: " + taskOf(pupil));
for (const low of [60, 62, 64, 65]) {
    pupil.time += 300;
    pupil.press([low, low === 60 || low === 65 ? low + 4 : low + 3]);
    pupil.ticks(1);
    pupil.releaseAll();
}
check(taskOf(pupil) === "chords3", "four thirds of the scale: " + taskOf(pupil));
for (const chord of [[60, 64, 67], [62, 65, 69], [65, 69, 72]]) {
    pupil.time += 400;
    pupil.press(chord);
    pupil.ticks(1);
    pupil.releaseAll();
}
check(taskOf(pupil) === "arp", "three chords of the mode: " + taskOf(pupil));
strokes(pupil, [60, 64, 67, 64, 60]);
check(taskOf(pupil) === "over", "the home chord note by note, up and back");
pupil.time += 300;
pupil.press([48, 52, 55]);
strokes(pupil, [72, 74, 76, 77]);
pupil.releaseAll();
check(taskOf(pupil) === "colour", "four notes over a held chord: " + taskOf(pupil));
strokes(pupil, [71, 72]);
check(taskOf(pupil) === "breath", "the note that colours the major, resolved by a step: " + taskOf(pupil));
strokes(pupil, [60, 62, 64, 65]);
pupil.ticks(14);
strokes(pupil, [67, 65, 64, 62]);
check(taskOf(pupil) === "loud", "four notes, a breath, four notes: " + taskOf(pupil));
strokes(pupil, [60, 62, 64, 65], 30);
strokes(pupil, [67, 65, 64, 62], 120);
check(taskOf(pupil) === "cadence", "four soft notes and four loud ones: " + taskOf(pupil));
check(pupil.run("progress.coach") === 15 && pupil.run("progress.jamPts") >= 149, "fifteen tasks should have paid 149 points, got " + pupil.run("progress.jamPts"));
pupil.box.paint();
// Everything the two columns can say fits them, in every style, mood, key and task.
const adviceTrouble = pupil.run(`(function () {
    var bad = [], most = 0, mostTask = 0;
    function lines(text, width) { return wrap(caps(text), width).length; }
    function advice(head, text, what) {
        var n = lines(head + ": " + text, ADVICE_W);
        most = Math.max(most, n);
        if (n > 4) { bad.push(what + " (" + n + " lines): " + text.substring(0, 50)); }
    }
    var keep = [jam.mood, jam.tonic, progress.coach];
    for (var s = 0; s < STYLES.length; s++) {
        var style = STYLES[s];
        for (var p = 0; p < style.parts.length; p++) {
            advice("Звук: " + PART_NAMES[style.parts[p]][0], SOUNDS[style.id][style.parts[p]], style.id + " sound of " + style.parts[p]);
            advice("Дальше", "Дорожка для " + PART_NAMES[style.parts[p]][1] + " есть, но клипа в ней нет. " + style[style.parts[p]], style.id + " next for " + style.parts[p]);
        }
        for (var k = 0; k < style.play.length; k++) { advice("Как играть", style.play[k], style.id + " tip"); }
        advice("Дальше", nextStep({ api: true, tempo: 300, has: {}, empty: {} }, style), style.id + " tempo");
        var all = { api: true, tempo: style.tempo[0], has: { drums: true, bass: true, chords: true, melody: true }, empty: {}, scenes: 12, arranged: 0, bars: 0, cues: 0 };
        advice("Дальше", nextStep(all, style), style.id + " scenes");
        all.scenes = 3; advice("Дальше", nextStep(all, style), style.id + " record");
        all.arranged = 3; all.bars = 16; advice("Дальше", nextStep(all, style), style.id + " bars");
        all.bars = 64; advice("Дальше", nextStep(all, style), style.id + " cues");
        all.cues = 2; advice("Дальше", nextStep(all, style), style.id + " space");
        all.space = true; advice("Дальше", nextStep(all, style), style.id + " limiter");
        all.limiter = true; advice("Дальше", nextStep(all, style), style.id + " end");
        var tags = projectTags({ api: true, tempo: 188, has: {}, empty: {}, clips: 9, scenes: 16, arranged: 9, bars: 1024, cues: 0 }, style), width = 0;
        for (var t = 0; t < tags.length; t++) { width += layout(tags[t][0]).w + TAG_GAP; }
        if (width > ADVICE_W) { bad.push(style.id + " tags " + width + " wider than the advice column " + ADVICE_W); }
    }
    for (var f in FORMS) { advice("Форма", FORMS[f][0], "form " + f); advice("Развитие", FORMS[f][1], "growth " + f); }
    for (var st = 0; st < STAGE_TIPS.length; st++) {
        for (var q = 0; q < STAGE_TIPS[st].length; q++) { advice("Стадия: " + STAGE_NAMES[st], STAGE_TIPS[st][q], "stage " + st + "/" + q); }
    }
    for (var m = 0; m < MOODS.length; m++) {
        jam.mood = m;
        for (var tonic = 0; tonic < 12; tonic += 1) {
            jam.tonic = tonic;
            for (var c = 0; c < COACH.length; c++) {
                progress.coach = c;
                var n = lines(coachText(), TASK_W);
                mostTask = Math.max(mostTask, n);
                if (n > 3) { bad.push("task " + COACH[c][0] + " in mood " + m + " on " + tonic + " (" + n + " lines)"); }
                advice("Зачем задание", coachWhy(), "why " + COACH[c][0] + " mood " + m);
            }
            advice(MOODS[m][0], "Лад: " + MOODS[m][1] + ". Гамма: " + coachNames(coachScale().slice(0, -1)) + ". Краска лада: F#. Эта нота отличает его от соседних ладов: задерживайся на ней.", "mood " + m);
            advice("Мимо лада", "Несколько нот подряд мимо лада. Гамма сейчас: " + coachNames(coachScale().slice(0, -1)) + ". Играй только клавиши с меткой, по одной и медленнее.", "sour " + m);
        }
    }
    advice("До виртуоза", "Признаков мастерства сейчас 0 из 7, нужно 4. Не хватает: " + SKILL_NAMES.join(", ") + ".", "rank");
    advice("Левая рука", "Мелодия есть, а опоры под ней нет. Левой рукой возьми аккорд F#m (F# A C#) и держи, пока правая играет.", "nochords");
    var head = "ЗАДАНИЕ 27/27 КРУГ 12";
    if (layout(head).w + 6 + layout("+100").w > TASK_W) { bad.push("the head of the task column is too wide: " + (layout(head).w + 6 + layout("+100").w) + " of " + TASK_W); }
    jam.mood = keep[0]; jam.tonic = keep[1]; progress.coach = keep[2]; coachReset();
    return bad.slice(0, 6).join("; ");
}())`);
check(adviceTrouble === "", "advice and tasks: " + adviceTrouble);
// The stage of the track is read from the Live Set.
check(pupil.run("jamStage({ api: true, has: {}, empty: {} }, STYLES[0])") === 0, "nothing yet: the idea");
check(pupil.run("jamStage({ api: true, has: { chords: true }, empty: {} }, STYLES[0])") === 1, "one part of three: the loop");
check(pupil.run("jamStage({ api: true, has: { chords: true, melody: true, bass: true }, scenes: 1, arranged: 0 }, STYLES[0])") === 2, "all parts, one scene: versions");
check(pupil.run("jamStage({ api: true, has: { chords: true, melody: true, bass: true }, scenes: 4, arranged: 3, bars: 64, cues: 2, space: true, limiter: true }, STYLES[0])") === 8, "everything in place: the finish");

// Noise costs points, but never a stage that is already open.
wipeDisk();
const rowdy = createTrainer(true);
// (The coach is put on a task that a fist on the keys cannot solve by chance.)
rowdy.run("progress.done = { 'start/0': 150 }; progress.coach = 12; recount(); enterJam(); while (STYLES[jam.style].id !== 'classic') { jamStyle(1); }");
for (let i = 0; i < 40 && rowdy.run("mood") > -2; i++) {
    rowdy.time += 200;
    rowdy.press([60, 61, 62, 63, 64, 65]);
    rowdy.ticks(1);
    rowdy.releaseAll();
}
check(rowdy.run("mood") === -2, "a fist on the keys should be cacophony");
check(rowdy.run("progress.points") < 150 && rowdy.run("progress.points") >= 100, "cacophony should cost points, got " + rowdy.run("progress.points"));
for (let i = 0; i < 90; i++) {
    rowdy.time += 200;
    rowdy.press([60, 61, 62, 63, 64, 65]);
    rowdy.ticks(1);
    rowdy.releaseAll();
}
check(rowdy.run("progress.points") === 100 && rowdy.run("progress.fines") === 50, "the fines should stop at the threshold of the open stage, got " + rowdy.run("progress.points"));
check(rowdy.run("groupOpen(1)") === true, "a fine must not close a stage");
rowdy.box.paint();

// Two ranks above the top mood, for playing that is steady, varied, wide,
// two-handed and clean at once; the last one also wants speed and chords.
wipeDisk();
const ace = createTrainer(true);
ace.run("enterJam(); while (STYLES[jam.style].id !== 'classic') { jamStyle(1); } progress.coach = 0; coachReset(); mood = 3; vibe = 0.95; lastOn = clock; groove = 2; mastery = 0.3; scorePlay(60, false, nowMs());");
check(ace.run("mastery") < 0.3 && ace.run("rank") === 0, "plain playing at the top mood is not mastery");
ace.run("groove = 10; recentPcs = [0, 2, 4, 5, 7, 9]; recentPitches = [48, 72]; handsAt = clock; sourAt = -1000; mastery = 0.49; scorePlay(60, false, nowMs());");
check(ace.run("rank") === 1 && ace.run("banner") === "ВИРТУОЗ!", "five skills at once should make a virtuoso, mastery " + ace.run("mastery"));
ace.run("mastery = 0.99; scorePlay(62, false, nowMs());");
check(ace.run("rank") === 1 && ace.run("mastery") <= 0.8, "the last rank is out of reach without speed and chords");
ace.run("for (var i = 0; i < 16; i++) { onsetTimes[i] = nowMs() - 2000 + i * 100; } recentChords = [['C', clock, 3], ['F', clock, 3], ['G7', clock, 4]]; mastery = 0.99; scorePlay(64, false, nowMs());");
check(ace.run("rank") === 2 && ace.run("banner") === "ЛЕГЕНДА!", "all seven skills should make a legend, mastery " + ace.run("mastery"));
check(ace.run("gaugeValue()") > ace.run("LEGEND_MARK"), "the gauge should stand past its last mark");
ace.box.paint();
ace.run("mood = 2; updateRank();");
check(ace.run("rank") === 0, "a rank is lost with the top mood");
// A combo in free play pays, and more with every sixteen strokes.
ace.run("mood = 2; combo = 15; progress.jamPts = 0; scorePlay(60, false, nowMs());");
check(ace.run("combo") === 16 && ace.run("progress.jamPts") === 2, "the sixteenth stroke at the second mood and the double pays 2, got " + ace.run("progress.jamPts"));
ace.run("scorePlay(61, true, nowMs());");
check(ace.run("combo") === 0, "a note outside the scale should end the combo");

// Copies of the trainer on several tracks act as one: what is done in one
// is taken over by the others within a copyB or two, and nothing is written
// back and forth.
wipeDisk();
const copyA = createTrainer(true);
const copyB = createTrainer(true);
copyA.time += 1000;
copyA.run("selectLesson(LESSONS.filter(function (l) { return l.id === 'start/0'; })[0]); phase = 'intro'; startLesson(); completeStep(); completeStep();");
copyA.ticks(8);
copyB.time += 1000;
copyB.ticks(40);
check(copyB.run("current.id") === "start/0" && copyB.run("phase") === "run" && copyB.run("step") === 2,
      "the second copy should be on the same step: " + copyB.run("current.id + ' ' + phase + ' ' + step"));
copyA.time += 1000;
copyA.run("enterJam(); jamStyle(1); jamStyle(1);");
copyA.ticks(8);
copyB.time += 1000;
copyB.ticks(40);
check(copyB.run("inJam()") === true && copyB.run("jam.style") === copyA.run("jam.style"), "the second copy should follow into free play and its style");
const saveName = Object.keys(files).filter((name) => /progress/.test(name))[0];
const stampBefore = JSON.parse(files[saveName]).stamp;
copyA.time += 5000;
copyB.time += 5000;
copyA.ticks(40);
copyB.ticks(40);
check(JSON.parse(files[saveName]).stamp === stampBefore, "the copies should not write back and forth");
copyB.time += 1000;
copyB.run("leaveJam();");
copyB.ticks(8);
copyA.time += 1000;
copyA.ticks(40);
check(copyA.run("inJam()") === false && copyA.run("current.id") === "start/0", "the first copy should follow the second back to the lesson");

// The copies hear as one. Ableton plays the keys into the track of one copy
// while another copy is on the screen: the hidden one hands every note over
// with the moment it was played, and the one on the screen shows and judges
// it. A pad of a drum track is no key of the piano: free play counts its
// rhythm, a lesson for the keys does not hear it.
wipeDisk();
const maxGlobals = {};
const frontCopy = createTrainer(true, maxGlobals);
const backCopy = createTrainer(true, maxGlobals);
// Time passes for both; only "front" is painted. Ticks fall every 83 ms.
function together(front, back, ms) {
    const end = front.time + ms;
    let next = front.time + 83 - (front.time % 83);
    while (next <= end) {
        front.time = back.time = next;
        front.box.tick();
        front.box.paintedAt = front.box.clock;
        front.box.paint();
        back.box.tick();
        next += 83;
    }
    front.time = back.time = end;
}
const CLASSIC = "enterJam(); while (STYLES[jam.style].id !== 'classic') { jamStyle(1); }";
frontCopy.run(CLASSIC);
backCopy.run(CLASSIC);
backCopy.ticks(3);          // it was on the screen once; from here on it is not
frontCopy.time = backCopy.time;
together(frontCopy, backCopy, 3000);
backCopy.box.note(60, 100);
check(backCopy.run("held.length") === 0, "a hidden copy should hand the key over and not take it itself");
together(frontCopy, backCopy, 83);
check(frontCopy.run("held.join()") === "60", "the copy on the screen should show the key played into another track, holds " + frontCopy.run("held.join()"));
backCopy.box.note(60, 0);
together(frontCopy, backCopy, 83);
check(frontCopy.run("held.length") === 0, "and let it go when the hand does");
// an even pulse stays even: 400 ms does not fall on the ticks, so judged by
// the tick they arrived on the strokes would stumble
together(frontCopy, backCopy, 3000);
for (let i = 0; i < 12; i++) {
    backCopy.box.note(60 + [0, 2, 4, 5][i % 4], 100);
    together(frontCopy, backCopy, 200);
    backCopy.box.note(60 + [0, 2, 4, 5][i % 4], 0);
    together(frontCopy, backCopy, 200);
}
check(frontCopy.run("groove") >= 9, "notes handed over should be judged by the moment they were played: groove " + frontCopy.run("groove"));
check(frontCopy.run("vibe") > 0.1 && backCopy.run("vibe") === 0, "the copy on the screen judges the playing, the hidden one does not: "
      + frontCopy.run("vibe") + " and " + backCopy.run("vibe"));
// the mood of the stage goes over to the copy that comes into sight next
frontCopy.run("vibe = 0.7; updateMood();");
together(frontCopy, backCopy, 200);
const moodBefore = frontCopy.run("mood");
backCopy.box.note(64, 100);
together(frontCopy, backCopy, 83);
check(frontCopy.run("held.join()") === "64", "a key is held on the screen");
backCopy.box.paint();       // the player picks the other track: now this copy is on the screen
check(moodBefore >= 2 && backCopy.run("mood") === moodBefore, "the copy that comes into sight should take the mood over: " + moodBefore + " and " + backCopy.run("mood"));
backCopy.box.note(64, 0);   // the key goes up on the track that is now in sight
together(backCopy, frontCopy, 166);
check(frontCopy.run("held.length") === 0, "a key handed to a copy should not stay down in it after the copy is hidden");
backCopy.box.note(67, 100);
check(backCopy.run("held.join()") === "67", "the copy on the screen hears its own track at once");
backCopy.box.note(67, 0);
// nobody on the screen (Ableton shows a clip, not the devices): every copy
// hears its own track, as a single trainer does
for (let i = 0; i < 14; i++) {
    frontCopy.time = backCopy.time = backCopy.time + 83;
    frontCopy.box.tick();
    backCopy.box.tick();
}
frontCopy.box.note(62, 100);
check(frontCopy.run("held.join()") === "62", "with no copy on the screen a copy should hear its own track");
frontCopy.box.note(62, 0);
// pads: the hidden copy stands on a track of drums
backCopy.devices[OWN].push(makeDevice("DrumGroupDevice"));
backCopy.run("drumsAskedAt = -100000;");
together(frontCopy, backCopy, 3000);
const pcsBefore = frontCopy.run("recentPcs.length");
backCopy.box.note(37, 100);
together(frontCopy, backCopy, 83);
check(frontCopy.run("held.length") === 0 && frontCopy.run("recentPcs.length") === pcsBefore, "a pad of a drum track is not a key of the piano");
check(frontCopy.run("lastOn") === frontCopy.run("clock"), "but free play should hear its stroke");
backCopy.box.note(37, 0);
together(frontCopy, backCopy, 83);
// a lesson for the keys does not hear the pads of another track
frontCopy.run("leaveJam(); selectLesson(LESSONS.filter(function (l) { return l.id === 'start/0'; })[0]); phase = 'intro'; startLesson();");
together(frontCopy, backCopy, 166);
backCopy.box.note(37, 100);
together(frontCopy, backCopy, 83);
check(frontCopy.run("held.length") === 0 && frontCopy.run("wrong") === false && frontCopy.run("phase") === "run",
      "a lesson for the keys should not hear a pad of another track");
backCopy.box.note(37, 0);
// a lesson for the pads does
frontCopy.run("selectLesson(LESSONS.filter(function (l) { return l.kind === 'drums'; })[0]); startLesson();");
together(frontCopy, backCopy, 166);
backCopy.box.note(36, 100);
together(frontCopy, backCopy, 83);
check(frontCopy.run("held.join()") === "36", "a lesson for the pads should hear the pads of the drum track, holds " + frontCopy.run("held.join()"));
backCopy.box.note(36, 0);
together(frontCopy, backCopy, 83);
check(frontCopy.run("held.length") === 0, "and their release");
// one trainer alone is not changed by any of this: it hears its track at once
const lone = createTrainer(true, {});
lone.run(CLASSIC);
lone.ticks(3);
lone.box.note(60, 100);
check(lone.run("held.join()") === "60" && lone.run("lastOn") === lone.run("clock"), "a single trainer should hear its own track at once");
lone.box.note(60, 0);
check(lone.run("theBand().seq") === undefined, "a single trainer has nobody to tell about its notes");
// and on a track of drums free play counts the rhythm of the pads, not their names
lone.devices[OWN].push(makeDevice("DrumGroupDevice"));
lone.run("drumsAskedAt = -100000; recentPcs = [];");
lone.time += 3000;
lone.box.note(37, 100);
check(lone.run("held.length") === 0 && lone.run("recentPcs.length") === 0 && lone.run("lastOn") === lone.run("clock"),
      "pads played into a drum track in free play are strokes, not notes of the scale");
lone.box.note(37, 0);
// The trainer must not wear Ableton out. A device that is not on the screen
// is not painted, and then it asks Ableton nothing; a still picture is
// renewed a few times a second, a lively one on every tick; and one LiveAPI
// object goes from place to place instead of a new one for every look.
wipeDisk();
const thrifty = createTrainer(true);
let redraws = 0;
thrifty.box.mgraphics.redraw = () => { redraws++; };
thrifty.run("enterJam(); project = null; looking = { track: 0, rows: [], restAt: 0 }; paintedAt = -1000; shownBefore = false;");
for (let i = 0; i < 200; i++) {
    thrifty.time += 83;
    thrifty.box.tick();     // no paint in between: the device is hidden
}
check(thrifty.run("project") === null && thrifty.run("looking.track") === 0, "a hidden trainer should not look through the Live Set");
check(redraws <= 55, "a hidden trainer should ask for a paint only three times a second, asked " + redraws + " times in 200 ticks");
thrifty.ticks(120);         // ticks() stands for a device on the screen
check(thrifty.run("project && project.api") === true, "a trainer on the screen should look through the Live Set");
thrifty.run("leaveJam(); mood = 0; vibe = 0; particles = []; popups = []; notes = []; lastOn = -1000; busyAt = -1000; bannerUntil = 0; shownPoints = progress.points;");
redraws = 0;
thrifty.ticks(36);
check(redraws >= 16 && redraws <= 20, "a still picture should be painted six times a second, asked " + redraws + " times in 36 ticks");
thrifty.time += 300;
thrifty.press([60]);
thrifty.release([60]);
redraws = 0;
thrifty.ticks(36);
check(redraws >= 36, "a picture with something going on should be painted on every tick, asked " + redraws + " times in 36 ticks");
// the roamer: with a LiveAPI that can be sent on, one object serves every look
let born = 0;
thrifty.box.LiveAPI = function (where) {
    born++;
    this.path = where;
    this.id = "5";
    Object.defineProperty(this, "type", { get: () => (this.path === "live_set" ? "Song" : "Track") });
    this.goto = (next) => { this.path = next; };
    this.get = () => [this.path];
    this.getcount = () => 0;
};
thrifty.run("roams = ''; roamer = null;");
check(thrifty.run("liveAt('live_set tracks 0').get('x')[0]") === "live_set tracks 0" && thrifty.run("liveAt('live_set tracks 1').get('x')[0]") === "live_set tracks 1",
      "the roamer should go where it is sent");
check(thrifty.run("roams") === "goto" && born <= 2, "one LiveAPI object should serve every look, made " + born);
// The verdict on playing in free play, on whole stretches of it. Noise must
// sink into cacophony even when every note is in the scale; real playing must
// rise as it always did; a beginner who is slow and uneven must not be told
// off. (The figures for good playing are the ones the trainer gave before
// free play learnt to tell random strokes from music: they must not move.)
function verdict(strokes, play) {
    wipeDisk();
    const t = createTrainer(true);
    t.run("enterJam(); while (STYLES[jam.style].id !== 'classic') { jamStyle(1); }");
    let chance = 12345;
    const dice = (n) => { chance = (chance * 16807) % 2147483647; return chance % n; };
    const wait = (ms) => { t.time += ms; for (let k = 0; k < Math.round(ms / 83); k++) { t.box.tick(); t.box.paintedAt = t.box.clock; } };
    const out = { lowest: 0, highest: 0, storms: 0 };
    for (let i = 0; i < strokes; i++) {
        play(i, dice, (pitches, gap, hold) => {
            pitches.forEach((p) => t.box.note(p, 100));
            wait(hold);
            pitches.forEach((p) => t.box.note(p, 0));
            wait(gap - hold);
        }, t);
        out.lowest = Math.min(out.lowest, t.run("mood"));
        out.highest = Math.max(out.highest, t.run("mood"));
        out.storms += t.run("mood") === -2 ? 1 : 0;
        out.vibe = t.run("vibe");
    }
    return out;
}
const WHITE_KEYS = [0, 2, 4, 5, 7, 9, 11];
const UP_AND_DOWN = [60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62];
const A_TUNE = [72, 74, 76, 74, 72, 71, 69, 71, 72, 76, 79, 77, 76, 74, 72, 74];
const FOUR_CHORDS = [[48, 52, 55], [53, 57, 60], [55, 59, 62], [57, 60, 64]];
let heard = verdict(60, (i, dice, strike) => strike([48 + 12 * dice(3) + WHITE_KEYS[dice(7)]], 80 + dice(400), 60));
check(heard.storms >= 20 && heard.highest <= 0, "random white keys in no rhythm should end in cacophony and never dance: " + JSON.stringify(heard));
heard = verdict(60, (i, dice, strike) => strike([48 + dice(36), 48 + dice(36), 48 + dice(36)], 350 + dice(300), 250));
check(heard.storms >= 40, "random bunches of keys should be cacophony: " + JSON.stringify(heard));
heard = verdict(60, (i, dice, strike) => strike([UP_AND_DOWN[i % UP_AND_DOWN.length]], 300, 240));
check(heard.lowest === 0 && heard.highest === 2 && Math.abs(heard.vibe - 0.61) < 0.03, "an even scale should rise to the second mood as before: " + JSON.stringify(heard));
heard = verdict(60, (i, dice, strike) => strike(FOUR_CHORDS[i % 4].map((p) => p + 12), 600, 450));
check(heard.lowest === 0 && heard.highest === 2 && Math.abs(heard.vibe - 0.75) < 0.03, "four chords in time should rise to the second mood as before: " + JSON.stringify(heard));
heard = verdict(60, (i, dice, strike) => strike([i % 2 === 0 ? [48, 53, 55, 57][Math.floor(i / 4) % 4] : A_TUNE[Math.floor(i / 2) % A_TUNE.length]], 300, 240));
check(heard.lowest === 0 && heard.highest >= 1 && Math.abs(heard.vibe - 0.52) < 0.04, "a bass and a melody two octaves apart, in time, are music and not wild leaps: " + JSON.stringify(heard));
heard = verdict(60, (i, dice, strike, t) => {
    if (i % 8 === 0) {
        FOUR_CHORDS[(i / 8 + 3) % 4].forEach((p) => t.box.note(p, 0));
        FOUR_CHORDS[(i / 8) % 4].forEach((p) => t.box.note(p, 100));
        t.time += 20;
    }
    strike([A_TUNE[i % A_TUNE.length]], 300, 240);
});
check(heard.lowest === 0 && heard.highest === 3, "a melody over chords that change should reach the top mood as before: " + JSON.stringify(heard));
heard = verdict(60, (i, dice, strike) => strike([A_TUNE[i % A_TUNE.length]], 270 + dice(60), 220));
check(heard.lowest === 0 && heard.highest === 2, "a melody with a little rubato should rise as before: " + JSON.stringify(heard));
heard = verdict(60, (i, dice, strike) => strike([UP_AND_DOWN[i % UP_AND_DOWN.length]], 700 + dice(900), 300));
check(heard.lowest === 0 && heard.highest === 0, "a slow and uneven beginner should be left in peace: no dance, no trouble: " + JSON.stringify(heard));
wipeDisk();
Object.assign(files, diskBeforeCoach);

// Everything free play prints fits its place, in every style, mood and key,
// and the advice for the project walks the whole road without repeating.
const jamTrouble = jammer.run(`(function () {
    var wide = TEXT_RIGHT - KX, bad = [];
    function lines(text, width) { return wrap(caps(text), width).length; }
    for (var s = 0; s < STYLES.length; s++) {
        var style = STYLES[s];
        if (layout(caps(style.name)).w > PW - 44) { bad.push(style.id + " name too wide"); }
        if (!SCENES[style.id]) { bad.push(style.id + " has no scenery"); }
        if (!style.play || style.play.length < 2) { bad.push(style.id + " has too few tips on playing"); }
        for (var tip = 0; style.play && tip < style.play.length; tip++) {
            if (lines("Как играть: " + style.play[tip], ADVICE_W) > 4) { bad.push(style.id + " tip on playing too long: " + style.play[tip]); }
        }
        var state = { api: true, tempo: 300, has: {}, empty: {}, clips: 0, scenes: 0, arranged: 0, bars: 0, cues: 0, space: false, limiter: false };
        var crowded = projectTags({ api: true, tempo: 188, has: {}, empty: {}, clips: 9, scenes: 16, arranged: 9, bars: 1024, cues: 0 }, style), crowd = 0;
        for (var c = 0; c < crowded.length; c++) { crowd += layout(crowded[c][0]).w + TAG_GAP; }
        if (crowd > ADVICE_W) { bad.push(style.id + ": the longest tags are wider than the column of the advice"); }
        var seen = {}, text = "";
        for (var step = 0; step < 30; step++) {
            text = nextStep(state, style);
            if (lines("Дальше: " + text, ADVICE_W) > 4) { bad.push(style.id + " advice too long: " + text); }
            if (seen[text]) { bad.push(style.id + " advice repeats: " + text); break; }
            seen[text] = true;
            var tags = projectTags(state, style), width = 0;
            for (var t = 0; t < tags.length; t++) { width += layout(tags[t][0]).w + TAG_GAP; }
            if (width > ADVICE_W) { bad.push(style.id + " tags too wide"); }

            // the player does what the advice says
            var part = null;
            for (var p = 0; p < style.parts.length && part === null; p++) {
                if (!style[style.parts[p]]) { bad.push(style.id + " says nothing about " + style.parts[p]); }
                if (!state.has[style.parts[p]]) { part = style.parts[p]; }
            }
            if (state.tempo > style.tempo[1]) { state.tempo = style.tempo[1]; }
            else if (part !== null && !state.empty[part]) { state.empty[part] = true; }
            else if (part !== null) { state.has[part] = true; }
            else if (state.scenes < 3 && state.arranged === 0) { state.scenes = 3; }
            else if (state.arranged === 0) { state.arranged = 4; state.bars = 8; }
            else if (state.bars < 32) { state.bars = 40; }
            else if (state.cues === 0) { state.cues = 2; }
            else if (!state.space) { state.space = true; }
            else if (!state.limiter) { state.limiter = true; }
            else { break; }
        }
        if (text.indexOf("Всё на месте") !== 0) { bad.push(style.id + " never gets to the end: " + text); }
        if (lines("Дальше: " + nextStep({ api: false }, style), ADVICE_W) > 4) { bad.push(style.id + " advice without Ableton too long"); }
    }
    for (var m = 0; m < MOODS.length; m++) {
        if (lines(MOODS[m][0] + ": " + MOODS[m][1], PW) > 2) { bad.push("mood " + m + " title too long"); }
        if (layout(MOODS[m][2]).w > 2 * R_IN - 8) { bad.push("mood " + m + " tag too wide for the middle of the wheel"); }
        for (var tonic = 0; tonic < 12; tonic++) {
            var names = [];
            for (var k = 0; k < MOODS[m][3].length; k++) { names.push(ROOT_NAMES[(tonic + MOODS[m][3][k]) % 12]); }
            if (layout("ГАММА: " + names.join(" ")).w > PW) { bad.push("scale of mood " + m + " on " + tonic + " too wide"); }
        }
    }
    return bad.slice(0, 6).join("; ");
}())`);
check(jamTrouble === "", "free play: " + jamTrouble);

// The choice is kept: the next trainer opens in free play, in the same style,
// and its button leads back to the lesson on the path.
jammer.ticks(8);
const jamAgain = createTrainer(true);
check(jamAgain.run("inJam()") === true && jamAgain.run("STYLES[jam.style].id") === "trance" && jamAgain.run("jam.tonic") === 9,
      "free play was not reopened as it was left: " + jamAgain.run("JSON.stringify(progress.jam)"));
jamAgain.click("free");
check(jamAgain.run("current.id") === "novice/2", "the button should lead back to the lesson on the path, got " + jamAgain.run("current.id"));
jamAgain.ticks(8);
check(createTrainer(true).run("inJam()") === false, "free play was reopened although it had been left");
for (const name of Object.keys(files)) {
    delete files[name];
}
Object.assign(files, diskBeforeJam);

// Free play reads the Live Set: which parts exist, by the devices, the names
// and the notes of the tracks, and says what the track needs next.
function addTrack(t, index, name, classes, clips) {
    const trackPath = "live_set tracks " + index;
    t.live[trackPath] = { name, counts: { clip_slots: 8, arrangement_clips: 0 } };
    t.devices[trackPath] = classes.map(makeDevice);
    for (let slot = 0; slot < 8; slot++) {
        t.live[trackPath + " clip_slots " + slot] = { has_clip: clips[slot] ? 1 : 0 };
        t.live[trackPath + " clip_slots " + slot + " clip"] = {
            length: 4, looping: 1,
            notes: (clips[slot] || []).map(([pitch, start]) => ({ pitch, start_time: start, duration: 0.25, velocity: 100 })),
        };
    }
}
const scout = createTrainer(true);
addTrack(scout, 0, "1 808 Core Kit", ["DrumGroupDevice"], [[[36, 0], [36, 1]]]);
addTrack(scout, 1, "2 Drift", ["MxDeviceMidiEffect", "Drift"], [[[40, 0], [43, 1], [45, 2]]]);     // low notes: a bass
addTrack(scout, 2, "3 MIDI", ["Operator"], [null, [[60, 0], [64, 0], [67, 0]]]);                    // stacked notes: chords
addTrack(scout, 3, "4 Lead", ["UltraAnalog"], []);                                                  // named for a melody, still empty
scout.live["live_set"].tempo = 138;
const found = scout.run("lookAtProjectNow()");
check(found.api === true && found.tracks === 4 && found.clips === 3 && found.scenes === 2, "the look at the Live Set miscounted: " + JSON.stringify(found));
check(found.has.drums && found.has.bass && found.has.chords && !found.has.melody && found.empty.melody,
      "the parts were told wrong: " + JSON.stringify([found.has, found.empty]));
scout.run("enterJam(); while (STYLES[jam.style].id !== 'trance') { jamStyle(1); }");
scout.ticks(40);
check(scout.run("project && project.has.drums") === true, "free play should look at the Live Set by itself, a track a tick");
check(/Дорожка для мелодии есть/.test(scout.run("nextStep(project, STYLES[jam.style])")), "the advice should ask for the melody: " + scout.run("nextStep(project, STYLES[jam.style])"));
scout.live["live_set tracks 3 clip_slots 0"].has_clip = 1;      // the melody goes into the first scene
scout.live["live_set"].tempo = 100;
scout.ticks(130);
check(/Темп сейчас 100/.test(scout.run("nextStep(project, STYLES[jam.style])")), "the wrong tempo should come first: " + scout.run("nextStep(project, STYLES[jam.style])"));
scout.live["live_set"].tempo = 140;
scout.ticks(130);
check(/Теперь сцены/.test(scout.run("nextStep(project, STYLES[jam.style])")), "with every part in place the advice should move on to scenes: " + scout.run("nextStep(project, STYLES[jam.style])"));
scout.box.paint();
for (const name of Object.keys(files)) {
    delete files[name];
}
Object.assign(files, diskBeforeJam);
// Free play recognises chords and their place in the key.
const free = createTrainer(true);
free.run("enterJam()");
check(free.run("phase") === "run", "free play should open at once");
const names = [[[60, 64, 67], "C"], [[57, 60, 64], "Am"], [[62, 65, 69, 72], "Dm7"], [[55, 59, 62, 65], "G7"], [[60, 65, 67], "Csus4"], [[66, 70, 73], "F#"]];
for (const [pitches, name] of names) {
    free.press(pitches);
    check(free.run("detectChord(unique(held.map(function (p) { return p % 12; })), held[0] % 12).name") === name, name + " not recognised");
    free.releaseAll();
}

// ------------------------------------------------- the mood of the stage

// Forgets everything the stage has heard so far.
const RESET = "vibe = 0; mood = 0; recentOns = []; recentPcs = []; pulse = 0; groove = 0; misses = 0; onsetMs = 0; "
    + "sameChord = 0; lastChord = ''; lastChordPcs = []; lastPitch = -1; lastMelody = -1000; chordChange = -1000;";

// Presses keys for some ticks, lets go, then waits.
function strike(t, pitches, holdTicks, restTicks) {
    t.press(pitches);
    t.ticks(holdTicks);
    t.releaseAll();
    t.ticks(restTicks);
}

const mood = (t) => t.run("mood");
const vibe = (t) => t.run("vibe");

// One note hammered in perfect time is not music.
free.run(RESET);
for (let i = 0; i < 40; i++) {
    strike(free, [60], 2, 2);
}
check(mood(free) === 0 && vibe(free) < 0.1, "one repeated note pleased the stage: mood " + mood(free) + ", vibe " + vibe(free));

// Two notes back and forth are not much either.
free.run(RESET);
for (let i = 0; i < 40; i++) {
    strike(free, [i % 2 ? 62 : 60], 2, 2);
}
check(mood(free) === 0, "two alternating notes started the dance: vibe " + vibe(free));

// A tune in the key, in steady time, does.
const tune = [60, 62, 64, 65, 67, 65, 64, 62];
free.run(RESET);
for (let i = 0; i < 48; i++) {
    strike(free, [tune[i % 8]], 2, 2);
}
const steadyTune = vibe(free);
check(mood(free) >= 1 && mood(free) < 3, "a steady tune should dance but not trip: mood " + mood(free) + ", vibe " + steadyTune);

// The same tune at random moments scores clearly lower: the stage feels rhythm.
free.run(RESET);
let dice = 7;
for (let i = 0; i < 48; i++) {
    dice = (dice * 1103 + 12345) % 2048;
    strike(free, [tune[i % 8]], 1, 1 + dice % 9);
}
check(vibe(free) < steadyTune - 0.15, "random timing scored " + vibe(free) + ", steady " + steadyTune);

// Chords in steady time: dance or fire, but not the top mood without a melody.
const triads = [[60, 64, 67], [65, 69, 72], [67, 71, 74], [57, 60, 64]];
free.run(RESET);
for (let i = 0; i < 32; i++) {
    strike(free, triads[i % 4], 8, 4);
}
const changingChords = vibe(free);
check(mood(free) >= 1 && mood(free) <= 2, "a chord progression should reach dance or fire: mood " + mood(free) + ", vibe " + changingChords);

// One chord over and over cools down.
free.run(RESET);
for (let i = 0; i < 32; i++) {
    strike(free, triads[0], 8, 4);
}
check(vibe(free) < changingChords - 0.2 && mood(free) <= 1, "one repeated chord scored " + vibe(free) + ", a progression " + changingChords);

// Chords with a melody on top, in time: only this reaches the top mood.
const leftHand = [[48, 52, 55], [53, 57, 60], [55, 59, 62], [45, 48, 52]];
const rightHand = [[72, 74, 76], [72, 69, 77], [74, 71, 79], [72, 76, 69]];
free.run(RESET);
for (let round = 0; round < 10; round++) {
    for (let c = 0; c < 4; c++) {
        free.press(leftHand[c]);
        free.ticks(3);
        for (const melody of rightHand[c]) {
            free.press([melody]);
            free.ticks(2);
            free.release([melody]);
            free.ticks(1);
        }
        free.releaseAll();
    }
}
check(mood(free) === 3, "chords with a melody should reach the top mood, got " + mood(free) + " at vibe " + vibe(free));
free.ticks(40); // the stage in full swing: plasma, trails, rockets

// Seventh chords and wide two-hand chords are harmony, not clashes.
for (const [pitches, name] of [[[60, 64, 67, 71], "Cmaj7"], [[55, 59, 62, 65], "G7"], [[50, 62, 65, 69, 72, 76], "a two-hand Dm9"]]) {
    free.run(RESET);
    free.ticks(40);
    free.press(pitches);
    check(vibe(free) >= 0, name + " was taken for a clash: vibe " + vibe(free));
    free.releaseAll();
}

// On the pads only the rhythm counts: a steady kick lifts the mood, a
// stumbling one does not.
free.run("selectLesson(LESSONS.filter(function (l) { return l.id === 'drums/1'; })[0])");
free.run(RESET);
for (let i = 0; i < 24; i++) {
    strike(free, [36], 1, 3);
}
const steadyKick = vibe(free);
check(steadyKick > 0.3, "a steady kick did not lift the mood: " + steadyKick);
free.run(RESET);
for (let i = 0; i < 24; i++) {
    dice = (dice * 1103 + 12345) % 2048;
    strike(free, [36], 1, 1 + dice % 9);
}
check(vibe(free) < steadyKick - 0.2, "a stumbling kick scored " + vibe(free) + ", a steady one " + steadyKick);
free.run("enterJam()");

// A fist on the keys brings the storm.
free.run(RESET);
free.ticks(40);
free.press([60, 61, 62, 63, 64, 65]);
check(free.run("mood") === -2, "a fist on the keys should bring the storm, got " + free.run("mood"));
free.releaseAll();
free.ticks(40); // lightning strikes during these
free.ticks(200);
check(free.run("mood") === 0 && free.run("vibe") === 0, "the mood should settle in silence");
check(free.run("particles.length") === 0, "particles never expire");

// ---------------------------------------------------------------- melodies

// A tune is taken key by key at the player's own speed. The keys need not be
// let go between the notes, and how even it went is judged by the lengths the
// notes should have.
const singer = createTrainer(true);
singer.run("progress.done = { 'start/0': 9000 }; recount();");
function openTune(t, id, start) {
    t.run("selectLesson(LESSONS.concat(COMPOSITIONS).filter(function (l) { return l.id === '" + id + "'; })[0])");
    t.box.paint();
    if (start) {
        t.click("main");
    }
}
const tuneOf = (t) => t.run("steps.map(function (s) { return { pitch: s.show[0], at: s.at, sound: s.sound, span: s.span, tune: !!s.tune }; })");

// What is written down: the tune of Tetris is Korobeiniki, note for note.
openTune(singer, "melody/0", false);
check(tuneOf(singer).map((s) => s.pitch).join(" ") === "76 71 72 74 72 71 69 69 72 76 74 72 71 72 74 76 72 69 69",
      "the first phrase of Korobeiniki is not what it was: " + tuneOf(singer).map((s) => s.pitch).join(" "));
check(tuneOf(singer).map((s) => s.span).join("") === "2112112112113122224", "the note lengths of Korobeiniki changed: " + tuneOf(singer).map((s) => s.span).join(""));
// Every tune fills its bars, stays on the keys of the screen and names a speed.
const TUNE_UNITS = [32, 32, 64, 32, 32, 32, 128, 32, 32, 32, 128, 32, 32, 64, 23, 25, 48];
const tunes = run("GROUPS.filter(function (g) { return g.id === 'melody'; })[0].lessons.map(function (l) { return { id: l.id, tempo: l.tempo, rhythm: l.rhythm, steps: buildSteps(l).map(function (s) { return { pitch: s.show[0], at: s.at, span: s.span, sound: s.sound, tune: !!s.tune }; }) }; })");
check(tunes.length === TUNE_UNITS.length, "the melody stage has " + tunes.length + " lessons, the test knows " + TUNE_UNITS.length);
tunes.forEach((item, index) => {
    const last = item.steps[item.steps.length - 1];
    check(item.steps.length >= 8 && item.steps.every((s) => s.tune), item.id + " is not a tune of at least eight notes");
    check(last.at + last.span === TUNE_UNITS[index], item.id + " is " + (last.at + last.span) + " units long, not " + TUNE_UNITS[index]);
    check(item.steps.every((s) => s.pitch >= 48 && s.pitch <= 83), item.id + " has a note beyond the keys on the screen");
    check(item.steps.every((s) => s.sound >= 1 && s.span >= s.sound), item.id + " has a note longer than the time until the next one");
    check(item.tempo >= 40 && item.tempo <= 200 && item.rhythm >= 1, item.id + " names no speed to be played at");
});

// Played legato and in time: every key goes down while the one before is
// still held. No mistake, and the evenness is that of a metronome.
openTune(singer, "melody/0", true);
check(singer.run("phase") === "run", "the tune did not start");
let phrase = tuneOf(singer);
phrase.forEach((s, i) => {
    singer.press([s.pitch]);
    check(singer.run("keyStates()[" + s.pitch + "]") === singer.run("LIME"), "the right key of a tune is not shown as right");
    if (i > 0 && phrase[i - 1].pitch !== s.pitch) {
        check(singer.run("keyStates()[" + phrase[i - 1].pitch + "]") === singer.run("LIME"), "the key of the note before turned wrong while it was still held");
        singer.release([phrase[i - 1].pitch]);
    } else if (i > 0) {
        check(singer.run("mistakes") === 0, "a note repeated in a tune was taken for a mistake");
    }
    singer.time += s.span * 250;
    if (phrase[i + 1] && phrase[i + 1].pitch === s.pitch) {
        singer.release([s.pitch]);  // the same key twice: it has to come up in between
    }
});
check(singer.run("phase") === "done" && singer.run("mistakes") === 0, "a tune played legato did not finish clean: " + singer.run("phase") + ", mistakes " + singer.run("mistakes"));
check(singer.run("reward.lines.join(' ')").indexOf("РОВНО 100%") >= 0, "a tune in perfect time got no bonus for it: " + singer.run("reward.lines.join(' ')"));
check(singer.run("tempoPlayed()") === 120, "a tune played at 120 was measured as " + singer.run("tempoPlayed()"));
singer.releaseAll();

// A tune with black keys and semitones, played legato: the note before still
// sounds under each new one, and the stage must not take that for clashes.
openTune(singer, "melody/16", true);
phrase = tuneOf(singer);
let lowestVibe = 1;
phrase.forEach((s, i) => {
    singer.press([s.pitch]);
    if (i > 0 && phrase[i - 1].pitch !== s.pitch) {
        singer.release([phrase[i - 1].pitch]);
    }
    singer.ticks(Math.max(1, Math.round(s.span * 250 / 83)));
    lowestVibe = Math.min(lowestVibe, singer.run("vibe"));
});
check(singer.run("phase") === "done" && singer.run("mistakes") === 0, "Fur Elise played legato did not finish clean");
check(lowestVibe >= 0 && singer.run("mood") >= 0, "a tune played right and legato upset the stage: vibe went down to " + lowestVibe);
singer.releaseAll();

// The same notes at equal steps, whatever their lengths, are not the tune's rhythm.
openTune(singer, "melody/0", true);
phrase = tuneOf(singer);
phrase.forEach((s) => {
    singer.press([s.pitch]);
    singer.release([s.pitch]);
    singer.time += 300;
});
check(singer.run("phase") === "done" && singer.run("reward.lines.join(' ')").indexOf("РОВНО") < 0, "a tune played with all notes equal was called even: " + singer.run("reward.lines.join(' ')"));

// A wrong key is a mistake at once, shown in red, and the tune waits.
openTune(singer, "melody/3", true);
phrase = tuneOf(singer);
singer.press([phrase[0].pitch + 1]);
check(singer.run("wrong") === true && singer.run("mistakes") === 1 && singer.run("step") === 0, "a wrong key in a tune was not a mistake");
check(singer.run("keyStates()[" + (phrase[0].pitch + 1) + "]") === singer.run("RED"), "a wrong key in a tune is not shown in red");
singer.releaseAll();
check(singer.run("wrong") === false, "the wrong key was let go, but the tune still says wrong");
// any octave will do
singer.press([phrase[0].pitch - 12]);
check(singer.run("step") === 1, "a note of a tune was not taken an octave lower");
singer.releaseAll();

// The trainer plays the tune itself: every note in its turn, each let go
// before the next, the whole of it in the time the lesson's speed gives.
openTune(singer, "melody/14", false);
check(singer.run("canListen()") === true && singer.run("phase") === "intro", "the title card of a tune offers no listening");
phrase = tuneOf(singer);
singer.sent.length = 0;
singer.tasks.length = 0;
const startedAt = singer.time;
singer.click("restart");
check(singer.run("!!tunePlay") === true && singer.tasks.length === 1, "the listen button did not start the tune");
singer.box.paint();
let fired = 0;
while (singer.tasks.length > 0 && fired < 500) {
    singer.fire();
    singer.box.paint();
    fired++;
}
const sounded = singer.sent.filter((m) => m[2] > 0).map((m) => m[1]);
check(sounded.join(" ") === phrase.map((s) => s.pitch).join(" "), "the trainer played other notes than the tune: " + sounded.join(" "));
let sounding = null;
for (const message of singer.sent) {
    if (message[2] > 0) {
        check(sounding === null, "a note of the played tune began before the one before was let go");
        sounding = message[1];
    } else {
        check(sounding === message[1], "the played tune let go of a note that was not sounding");
        sounding = null;
    }
}
check(sounding === null && singer.run("!!tunePlay") === false && singer.run("previewNotes.length") === 0, "the played tune did not end clean");
const tuneMs = 23 * 60000 / (60 * 4);    // 23 sixteenths at 60 beats a minute
check(Math.abs(singer.time - startedAt - 500 - tuneMs) < tuneMs * 0.02, "the played tune took " + (singer.time - startedAt - 500) + " ms, expected about " + tuneMs);
// A key pressed while it plays stops it; the press starts the lesson.
singer.click("restart");
singer.fire();
singer.press([60]);
check(singer.run("!!tunePlay") === false && singer.tasks.length === 0 && singer.run("phase") === "run", "a key press did not take over from the playing trainer");
singer.releaseAll();
// In the lesson the button plays on from the note the player stands at.
solveStep(singer);
solveStep(singer);
singer.sent.length = 0;
singer.click("main");
check(singer.sent.length === 1 && singer.sent[0][1] === phrase[2].pitch, "listening inside the lesson did not begin at the current note");
singer.box.stopPreview();
check(singer.tasks.length === 0, "stopping left a note of the tune scheduled");
openTune(singer, "melody/2", true);
singer.click("main");
check(singer.run("tunePlay.to === tuneStop(step) && tunePlay.to < steps.length"),
    "listening inside a regular melody lesson should still preview just two bars");
singer.box.stopPreview();

// ---- which copy sounds what the trainer plays

// Two copies: one on a track of drums, one on a track with a synth. A tune
// played by the copy on the drums would fall into the Drum Rack and not be
// heard, so it hands the notes to the copy on the synth, which plays them by
// its own clock; and a pad asked for on the synth copy is sounded on the drums.
const noteOns = (t) => t.sent.filter((m) => m[2] > 0).map((m) => m[1]).join(" ");
const noteOffs = (t) => t.sent.filter((m) => m[2] === 0).map((m) => m[1]).join(" ");
// The copies of one Live Set live by one clock.
function sameTime(copies) {
    const now = Math.max(...copies.map((t) => t.time));
    copies.forEach((t) => { t.time = now; });
}
function tickAll(copies, n) {
    for (let i = 0; i < n; i++) {
        sameTime(copies);
        copies.forEach((t) => { t.time += 83; t.box.tick(); });
    }
}
// Lets every scheduled task of every copy do its work, in the order of time.
// Returns the moments at which notes began, by the common clock. For a loop
// the caller specifies how many notes to play before stopping the test clock.
function playOut(copies, noteLimit = Infinity) {
    const began = [];
    let rounds = 0;
    for (;;) {
        let first = null;
        for (const t of copies) {
            for (const entry of t.tasks) {
                if (!first || entry.due < first.entry.due) {
                    first = { t, entry };
                }
            }
        }
        if (!first || began.length >= noteLimit || rounds++ > 2000) {
            break;
        }
        first.t.tasks.splice(first.t.tasks.indexOf(first.entry), 1);
        copies.forEach((t) => { t.time = Math.max(t.time, first.entry.due); });
        const before = copies.map((t) => t.sent.length);
        first.entry.work();
        copies.forEach((t, i) => {
            for (const message of t.sent.slice(before[i])) {
                if (message[2] > 0) {
                    began.push(first.t.time);
                }
            }
        });
    }
    return began;
}
function listen(copies, t, button) {
    sameTime(copies);
    copies.forEach((copy) => { copy.sent.length = 0; });
    t.click(button);
    sameTime(copies);
}
const duet = {};
const onDrums = createTrainer(true, duet);
const onSynth = createTrainer(true, duet);
const pair = [onDrums, onSynth];
onDrums.devices[OWN].push(makeDevice("DrumGroupDevice"));
pair.forEach((copy) => copy.run("progress.done = { 'start/0': 9000 }; recount();"));
tickAll(pair, 13);      // each has said what kind of track it stands on
check(duet.smk_trainer_band.padsAlive > 0 && duet.smk_trainer_band.keysAlive > 0, "the copies did not tell each other they are there");
openTune(onDrums, "melody/0", false);
phrase = tuneOf(onDrums);
listen(pair, onDrums, "restart");
const askedAt = onDrums.time;
check(onDrums.run("!!tunePlay && previewFar") === true, "the copy on the drums did not hand its tune over");
tickAll(pair, 1);
check(duet.smk_trainer_band.planBy === onSynth.run("me"), "the copy on the synth did not take the tune");
let began = playOut(pair);
check(noteOns(onDrums) === "", "the copy on the drums played the tune into its own Drum Rack: " + noteOns(onDrums));
check(noteOns(onSynth) === phrase.map((s) => s.pitch).join(" "), "the copy on the synth did not sound the tune of the other copy: " + noteOns(onSynth));
check(noteOffs(onSynth) === noteOns(onSynth), "the copy on the synth did not let go of every note of the tune: " + noteOffs(onSynth));
// in time: every note at its moment, counted from the plan, at 120 beats a minute in eighths
phrase.forEach((s, i) => {
    check(Math.abs(began[i] - (askedAt + 180 + s.at * 250)) <= 2, "note " + i + " of the handed-over tune began " + (began[i] - askedAt) + " ms after the click, expected " + (180 + s.at * 250));
});
check(onDrums.run("!!tunePlay || previewFar || previewNotes.length > 0") === false, "the copy that asked did not finish its part of the tune");
check(onDrums.run("clock - soundlessAt < 60") === false, "the tune was sounded by another copy, yet the trainer says there is no sound");
// a chord from the wheel goes the same way
tickAll(pair, 13);      // time has passed while the tune played: the copies are still there
sameTime(pair);
pair.forEach((copy) => { copy.sent.length = 0; });
onDrums.clickWheel(0, 0);
sameTime(pair);
tickAll(pair, 1);
playOut(pair);
check(noteOns(onDrums) === "" && noteOns(onSynth).split(" ").length === 3 && noteOffs(onSynth).split(" ").length === 3,
      "a chord clicked on the drums copy: own " + noteOns(onDrums) + ", the other " + noteOns(onSynth) + " / " + noteOffs(onSynth));
// stopped in the middle of a note: the copy that sounds it lets go on its next tick
tickAll(pair, 13);
listen(pair, onDrums, "restart");
tickAll(pair, 1);
tickAll(pair, 3);
onSynth.fire();
check(noteOns(onSynth) === String(phrase[0].pitch), "the second listening did not begin: " + noteOns(onSynth));
sameTime(pair);
onDrums.click("restart");
sameTime(pair);
check(onDrums.run("!!tunePlay") === false, "the second click did not stop the tune");
tickAll(pair, 1);
check(noteOffs(onSynth) === String(phrase[0].pitch) && onSynth.tasks.length === 0 && onDrums.tasks.length === 0, "a tune stopped on the drums copy left its note sounding on the synth: " + noteOffs(onSynth));

// The remote synth must keep looping past the first pass, and stopping on
// the drums copy must release the synth's currently playing note.
openTune(onDrums, "compositions/0", false);
const routedFragment = tuneOf(onDrums).slice(0, onDrums.run("activeFragment.to")).map((s) => s.pitch);
tickAll(pair, 13);
listen(pair, onDrums, "loopFragment");
check(onDrums.run("fragmentLoop && !tunePlay") && noteOns(onDrums) === "" && noteOns(onSynth) === "",
    "arming the routed loop should not start preview");
listen(pair, onDrums, "free");
tickAll(pair, 1);
playOut(pair, routedFragment.length + 2);
check(noteOns(onDrums) === "" && noteOns(onSynth) === routedFragment.concat(routedFragment.slice(0, 2)).join(" ")
    && onDrums.run("previewFar && !!tunePlay.loopMs") && onSynth.run("!!singing"),
    "a routed fragment loop did not repeat through the synth copy");
listen(pair, onDrums, "free");
tickAll(pair, 1);
check(onDrums.run("fragmentLoop && !tunePlay && !previewFar") && onSynth.run("!singing") && onSynth.tasks.length === 0
    && onDrums.tasks.length === 0 && noteOffs(onSynth) === String(routedFragment[1]),
    "stopping the routed preview disarmed the loop or left a stuck note or pending voice");

// Two cancellations can reach the shared bus before the synth's next tick.
// The newer cancellation must still release the note from the older loop.
tickAll(pair, 13);
listen(pair, onDrums, "free");
tickAll(pair, 1);
playOut(pair, 1);
const olderPlan = onSynth.run("singing && singing.id");
check(olderPlan && noteOns(onSynth) === String(routedFragment[0])
    && onSynth.run("Object.keys(singing.down).length === 1"), "the older routed loop did not hold its first note");
onDrums.run("stopPreview(); playFragment(); stopPreview();");
const lastCancellation = duet.smk_trainer_band.planStop;
check(lastCancellation > olderPlan && lastCancellation === duet.smk_trainer_band.planSeq
    && onDrums.run("!tunePlay && !previewFar") && onSynth.run("singing && singing.id") === olderPlan,
    "the test did not cancel two plans before the receiver's next tick");
tickAll(pair, 1);
check(onSynth.run("!singing") && onSynth.tasks.length === 0 && onDrums.tasks.length === 0
    && noteOns(onSynth) === String(routedFragment[0]) && noteOffs(onSynth) === noteOns(onSynth),
    "a newer cancellation hid an earlier stopped loop and left its note or timer active");

// the other way round: a pad of a drum lesson, asked for on the synth copy
onSynth.run("selectLesson(LESSONS.filter(function (l) { return l.id === 'drums/1'; })[0]); phase = 'intro'; startLesson();");
onSynth.box.paint();
check(onSynth.run("mainAction()") === "ПОСЛУШАТЬ" && onSynth.run("showsPads()") === true, "the drum lesson offers no listening: " + onSynth.run("mainAction()"));
tickAll(pair, 13);
listen(pair, onSynth, "main");
tickAll(pair, 1);
playOut(pair);
check(noteOns(onSynth) === "" && noteOns(onDrums) !== "", "a pad listened to on the synth copy: own " + noteOns(onSynth) + ", the drums copy " + noteOns(onDrums));
// A copy that has never been on the screen plays for the others all the same:
// it wakes up by itself two seconds after loading.
const trio = {};
const drumsOfThree = createTrainer(true, trio);
const firstSynth = createTrainer(true, trio, true);
const secondSynth = createTrainer(true, trio, true);
const three = [drumsOfThree, firstSynth, secondSynth];
drumsOfThree.devices[OWN].push(makeDevice("DrumGroupDevice"));
drumsOfThree.run("progress.done = { 'start/0': 9000 }; recount();");
check(firstSynth.run("!!ticker") === false && firstSynth.tasks.length === 1, "a copy that was never painted should wait for its wake-up");
firstSynth.fire();
secondSynth.fire();
check(firstSynth.run("!!ticker") === true, "a copy that was never painted did not start by itself");
tickAll(three, 13);
// The copy the keys were last played on is the one that sounds them.
secondSynth.box.note(60, 100);
secondSynth.box.note(60, 0);
openTune(drumsOfThree, "melody/3", false);
listen(three, drumsOfThree, "restart");
tickAll(three, 2);
playOut(three);
check(noteOns(firstSynth) === "" && noteOns(secondSynth) === tuneOf(drumsOfThree).map((s) => s.pitch).join(" "),
      "the tune went to a copy the keys were not played on: " + noteOns(firstSynth) + " / " + noteOns(secondSynth) + ", own " + noteOns(drumsOfThree));
// A copy alone on a track of drums has nobody to hand the tune to: it plays
// it where it stands and says that this will not be heard.
const drumsAlone = createTrainer(true, {});
drumsAlone.devices[OWN].push(makeDevice("DrumGroupDevice"));
drumsAlone.run("progress.done = { 'start/0': 9000 }; recount();");
drumsAlone.ticks(13);
openTune(drumsAlone, "melody/0", false);
drumsAlone.sent.length = 0;
drumsAlone.click("restart");
drumsAlone.box.paint();
check(noteOns(drumsAlone) === String(phrase[0].pitch) && drumsAlone.run("clock - soundlessAt < 60") === true, "a lone copy on the drums: played " + noteOns(drumsAlone) + ", notice " + drumsAlone.run("clock - soundlessAt"));
drumsAlone.box.stopPreview();
check(singer.run("soundlessAt") < 0, "a copy on a synth track said its tune has no sound");

// ---- a tune of the player's own, out of a clip

const own = createTrainer(true);
own.run("progress.done = { 'start/0': 9000 }; recount();");
const wideText = own.run("TEXT_RIGHT - KX");
const hintFits = (what) => check(own.run("wrap('КАК: ' + current.hint, " + wideText + ").length") <= 2, "own melody, " + what + ": the hint does not fit: " + own.run("current.hint"));
// No clip: the lesson says where to get one, and does not start.
openTune(own, "ownmelody/0", true);
check(own.run("phase") === "intro" && own.run("steps.length") === 0, "a clip lesson without a clip started anyway");
check(own.run("current.hint").indexOf("ПЕРЕТАЩИ") >= 0, "a clip lesson without a clip does not say what to do: " + own.run("current.hint"));
hintFits("no clip");
own.press([60]);
own.releaseAll();
check(own.run("phase") === "intro", "a key press started a clip lesson that has no notes");
// A clip: a chord (its top is the tune), a triplet, a long note with an
// accompaniment under it, a muted note, and one note in the fifth bar.
own.live[OWN + " clip_slots 3"].has_clip = 1;
const tuneClip = own.live[OWN + " clip_slots 3 clip"];
addNote(tuneClip, 64, 0, 1);
addNote(tuneClip, 72, 0, 1);
addNote(tuneClip, 74, 1, 1 / 3);
addNote(tuneClip, 76, 1 + 1 / 3, 1 / 3);
addNote(tuneClip, 77, 1 + 2 / 3, 1 / 3);
addNote(tuneClip, 79, 2, 2);
addNote(tuneClip, 55, 2.5, 0.5);
addNote(tuneClip, 84, 3, 0.5);
tuneClip.notes[tuneClip.notes.length - 1].mute = 1;
addNote(tuneClip, 60, 16, 1);
openTune(own, "ownmelody/0", true);
check(own.run("phase") === "run", "a clip lesson with a clip did not start");
check(tuneOf(own).map((s) => s.pitch).join(" ") === "72 74 76 77 79", "the tune read from the clip is " + tuneOf(own).map((s) => s.pitch).join(" "));
check(tuneOf(own).map((s) => s.span).join(" ") === "12 4 4 4 24", "the lengths read from the clip are " + tuneOf(own).map((s) => s.span).join(" "));
check(own.run("current.tempo") === 200, "a clip lesson does not play at Ableton's tempo: " + own.run("current.tempo"));
hintFits("a part");
tuneOf(own).forEach(() => solveStep(own));
check(own.run("phase") === "done" && own.run("reward.gain") > 0, "a clip lesson gave nothing");
const ownFirst = own.run("progress.points");
// again: the same part, and a repeat pays a little
own.click("restart");
check(own.run("phase") === "run" && own.run("steps.length") === 5, "a clip lesson did not start again");
tuneOf(own).forEach(() => solveStep(own));
check(own.run("progress.points") === ownFirst + own.run("REPEAT_PAY"), "the repeat of a clip lesson paid " + (own.run("progress.points") - ownFirst));
// the second part is the fifth bar; a third there is not
openTune(own, "ownmelody/1", true);
check(tuneOf(own).map((s) => s.pitch).join(" ") === "60", "the second part of the clip is " + tuneOf(own).map((s) => s.pitch).join(" "));
solveStep(own);
openTune(own, "ownmelody/2", true);
check(own.run("phase") === "intro" && own.run("current.hint").indexOf("ТАКОЙ ЧАСТИ") >= 0, "a part the clip does not have: " + own.run("current.hint"));
hintFits("no such part");
openTune(own, "ownmelody/8", true);
check(tuneOf(own).map((s) => s.pitch).join(" ") === "72 74 76 77 79 60", "the whole clip is " + tuneOf(own).map((s) => s.pitch).join(" "));
hintFits("the whole clip");
// The clip open in the editor comes first.
own.live["live_set view detail_clip"] = { notes: [] };
addNote(own.live["live_set view detail_clip"], 65, 0, 1);
addNote(own.live["live_set view detail_clip"], 67, 1, 1);
openTune(own, "ownmelody/0", true);
check(tuneOf(own).map((s) => s.pitch).join(" ") === "65 67", "the clip open in the editor was not the one read");
delete own.live["live_set view detail_clip"];
// A long clip gets longer parts, so that the eight lessons cover it all.
own.live = freshLive();
clipWithTune(own.live, 100);
openTune(own, "ownmelody/6", true);
check(own.run("phase") === "run", "the last part of a long clip is empty");
check(own.run("current.hint").indexOf("ЧАСТЕЙ: 7") >= 0 && own.run("current.hint").indexOf("ТАКТЫ 97-112") >= 0, "a clip of 100 bars is cut as: " + own.run("current.hint"));
check(own.run("steps.length") === 16, "the last part of a clip of 100 bars has " + own.run("steps.length") + " notes");
hintFits("a long clip");
openTune(own, "ownmelody/7", true);
check(own.run("phase") === "intro" && own.run("current.hint").indexOf("ТАКОЙ ЧАСТИ") >= 0, "an eighth part of a clip that has seven: " + own.run("current.hint"));
// the whole of it is more than a lesson takes: the first 200 notes, and the lesson says so
openTune(own, "ownmelody/8", true);
check(own.run("steps.length") === 200 && own.run("current.hint").indexOf("ПЕРВЫЕ 200 НОТ") >= 0, "the whole of a long clip: " + own.run("steps.length") + " notes, " + own.run("current.hint"));
hintFits("a clip cut short");
for (let i = 0; i < 120; i++) {
    solveStep(own);
}
own.ticks(2);
check(!own.astray && !singer.astray, "a tune drew outside the device: " + (own.astray || singer.astray));
// Outside Ableton the lesson says so.
const unplugged = createTrainer(false);
unplugged.run("progress.done = { 'start/0': 9000 }; recount();");
openTune(unplugged, "ownmelody/0", true);
check(unplugged.run("phase") === "intro" && unplugged.run("current.hint").indexOf("ABLETON") >= 0, "a clip lesson outside Ableton: " + unplugged.run("current.hint"));

// The dedicated button opens all 13 songs at once, even before the first
// course lesson is completed. The built-in folk tune needs no MIDI file.
function standardMidi(format, tracks, endDelays = []) {
    const chunk = (type, bytes) => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(bytes.length);
        return Buffer.concat([Buffer.from(type, "ascii"), length, Buffer.from(bytes)]);
    };
    const header = Buffer.alloc(6);
    header.writeUInt16BE(format, 0);
    header.writeUInt16BE(tracks.length, 2);
    header.writeUInt16BE(96, 4);
    return Buffer.concat([chunk("MThd", header),
        ...tracks.map((track, index) => chunk("MTrk", [...track, ...(endDelays[index] || [0]), 0xFF, 0x2F, 0]))]);
}

// Synthetic SMF files exercise tempo, running status, a two-byte delta,
// simultaneous melody/drums and notes starting away from beat 0.
const smf0 = standardMidi(0, [[
    0, 0xFF, 0x51, 3, 0x09, 0x27, 0xC0,
    0, 0x90, 60, 100,
    48, 60, 0,
    0x81, 0x10, 64, 100,
    96, 64, 0,
]]);
const smf1 = standardMidi(1, [
    [0, 0xFF, 0x51, 3, 0x0B, 0x71, 0xB0],
    [0, 0x99, 36, 120, 48, 0x89, 36, 0, 48, 0x99, 38, 120, 48, 0x89, 38, 0],
    [48, 0x91, 72, 100, 48, 0x81, 72, 0, 48, 0x91, 76, 100, 96, 0x81, 76, 0],
], [[0x83, 0], [0], [96]]); // four beats overall, even though the melody ends earlier
function parseTestMidi(t, bytes) {
    return t.run("parseMidiFile(" + JSON.stringify(Array.from(bytes)) + ")");
}
function rejectedTestMidi(t, bytes) {
    try {
        parseTestMidi(t, bytes);
        return false;
    } catch (error) {
        return true;
    }
}
const noteSequence = (score) => score.notes.map((n) => [n.pitch, n.start_time, n.duration].join(":")).join(" ");
const midi0 = parseTestMidi(trainer, smf0);
check(midi0.tempo === 100 && midi0.durationBeats === 3 && noteSequence(midi0) === "60:0:0.5 64:2:1",
    "SMF format 0 did not read tempo/running status/variable-length delta correctly");
const midi1 = parseTestMidi(trainer, smf1);
check(midi1.tempo === 80 && midi1.durationBeats === 4 && noteSequence(midi1) === "72:0.5:0.5 76:1.5:1",
    "SMF format 1 did not read global tempo, melodic notes and the latest end-of-track time");
check(rejectedTestMidi(trainer, Buffer.from("not midi")) && rejectedTestMidi(trainer, smf1.subarray(0, smf1.length - 2))
    && rejectedTestMidi(trainer, standardMidi(2, [[0, 0x90, 60, 100, 48, 0x80, 60, 0]]))
    && rejectedTestMidi(trainer, standardMidi(0, [[0, 0x99, 36, 100, 48, 0x89, 36, 0]])),
    "the MIDI parser accepted an invalid, truncated, format 2 or percussion-only file");

const expectedSongs = ["tetris", "mario", "doom", "duke-nukem", "firestarter", "omen", "magic-fly", "just-blue",
    "pop-corn", "magnetic-fields", "symphony", "pulstar", "space-melody"];
check(run("COMPOSITIONS.map(function (l) { return l.song; }).join()") === expectedSongs.join(),
    "the compositions catalog omitted or reordered a song");
check(run("PATH.indexOf('compositions') < 0 && !LESSONS.some(function (l) { return l.id.indexOf('compositions/') === 0; })"),
    "the compositions catalog should be separate from the course");
check(run("BUTTONS.compositions[0] >= SX + SW && BUTTONS.compositions[3] > BUTTONS.compositions[2]"),
    "the compositions control should be a vertical button to the right of the stage");
openTune(unplugged, "melody/2", false);
const folkTune = JSON.stringify(tuneOf(unplugged));
const diskBeforeSongs = Object.assign({}, files);
wipeDisk();
const standalone = createTrainer(false);
standalone.click("compositions");
check(standalone.run("inCompositions() && current.id === 'compositions/0' && phase === 'intro' && progress.points === 0"),
    "the compositions button did not open Tetris for a new player");
standalone.click("main");
check(standalone.run("phase") === "run" && JSON.stringify(tuneOf(standalone)) === folkTune,
    "Tetris should play the full built-in Korobeiniki without Ableton");
const builtinFragmentEnd = standalone.run("activeFragment.to");
for (let i = 0; i < builtinFragmentEnd; i++) {
    solveStep(standalone);
}
check(standalone.run("phase === 'done' && step < steps.length && !progress.done['compositions/0'] && progress.last === 'start/0' && pathDone === 0"),
    "the partial default fragment continued into the full tune, scored it, or changed the course position");
standalone.click("next");
check(standalone.run("current.id === 'compositions/1' && phase === 'intro' && steps.length === 0"),
    "a song without a file should remain on its title card");
standalone.click("compositions");
check(standalone.run("!inCompositions() && current.id === 'start/0'"), "the compositions button did not return to the course");
openTune(standalone, "novice/1", false);
standalone.click("compositions");
standalone.click("compositions");
check(standalone.run("!inCompositions() && current.id === 'novice/1' && progress.last === 'novice/1'"),
    "visiting the catalog overwrote the prior course lesson");
standalone.click("free");
check(standalone.run("inJam()"), "free play did not open from the course");
standalone.click("compositions");
check(standalone.run("inCompositions() && current.id === 'compositions/1'"), "the catalog did not reopen the last selected song from free play");
standalone.click("compositions");
check(standalone.run("inJam() && progress.last === 'novice/1'"), "leaving the catalog did not restore free play");

// Personal files are read on entry. Songs then play at their own MIDI tempo
// with no Live API and no clip selected. The disk fixture exceeds 60 KB.
const fileName = SAVE_DIR + "smk_compositions.json";
const library = {
    mario: {
        tempo: 137,
        notes: [
            { pitch: 64, start_time: 0, duration: 0.5 },
            { pitch: 71, start_time: 0.75, duration: 0.25 },
        ],
    },
    doom: {
        tempo: 99,
        notes: [{ pitch: 72, start_time: 0.25, duration: 0.5 }],
    },
    "duke-nukem": {
        tempo: 120,
        notes: [
            { pitch: 60, start_time: 0, duration: 0.5 },
            { pitch: 62, start_time: 1, duration: 0.25 },
            { pitch: 64, start_time: 2.5, duration: 1.5 },
            { pitch: 67, start_time: 7, duration: 0.5 },
            { pitch: 69, start_time: 14, duration: 0.75 },
        ],
    },
};
files[fileName] = JSON.stringify(library).padStart(66000, " ");
const personal = createTrainer(false);
personal.click("compositions");
personal.click("next");
check(personal.run("current.id === 'compositions/1' && current.tempo === 137 && canListen()")
    && tuneOf(personal).map((s) => s.pitch).join(" ") === "64 71",
    "Mario did not load its own notes and tempo directly from the personal library");
const beforeListen = personal.sent.length;
personal.click("restart");
check(personal.run("!!tunePlay") && personal.sent.slice(beforeListen).some((message) => message[1] === 64 && message[2] > 0),
    "the Listen button did not sound the first note from the personal library");
personal.click("next");
check(personal.run("current.id === 'compositions/2' && current.tempo === 99 && !tunePlay")
    && tuneOf(personal).map((s) => s.pitch).join(" ") === "72",
    "switching songs did not stop preview or select the second file");
personal.sent.length = 0;
personal.click("restart");
const doomStarted = personal.time;
check(noteOns(personal) === "72" && personal.run("steps[0].at / current.rhythm === 0.25 && tuneEnd() / current.rhythm === 0.75"),
    "whole playback did not start immediately or modified the timeline from older JSON");
const doomBeat = 60000 / 99;
check(playOut([personal]).length === 0 && Math.abs(personal.time - doomStarted - 0.5 * doomBeat) < 0.01
    && noteOffs(personal) === "72", "whole playback timed its final note from the start of the original rest");
personal.click("loopFragment");
personal.sent.length = 0;
personal.click("free");
const doomLoopStarted = personal.time;
check(noteOns(personal) === "72", "a loop waited through the opening rest before the first note");
const doomLoopStarts = playOut([personal], 5);
check(doomLoopStarts.length === 5 && doomLoopStarts.every((time, index) =>
    Math.abs(time - doomLoopStarted - 0.75 * (index + 1) * doomBeat) < 0.01),
    "rounding the fractional loop duration accumulated tempo drift");
personal.click("loopFragment");
personal.click("next");

onDrums.click("compositions"); // leave and re-enter to read the new personal file
onDrums.click("compositions");
openTune(onDrums, "compositions/2", false);
tickAll(pair, 13);
listen(pair, onDrums, "loopFragment");
listen(pair, onDrums, "free");
const doomRoutedAt = onDrums.time + onDrums.run("PLAN_LEAD");
tickAll(pair, 1);
const doomRoutedStarts = playOut(pair, 3);
check(noteOns(onDrums) === "" && noteOns(onSynth) === "72 72 72" && doomRoutedStarts.length === 3
    && doomRoutedStarts.every((time, index) => Math.abs(time - doomRoutedAt - 0.75 * index * doomBeat) < 0.01),
    "the linked synth waited through the opening rest after handoff or changed the loop period");
listen(pair, onDrums, "loopFragment");
tickAll(pair, 1);

const ribbonLeft = personal.run("KX");
const wheel = (x, y, delta) => personal.box.onwheel(x, y, 0, delta);
check(personal.run("current.id === 'compositions/3' && ribbonZoom === 3"), "the song and its default zoom did not load");
wheel(15, 5, 1);
check(personal.run("ribbonZoom") === 3, "scrolling outside the title ribbon changed its zoom");
for (let i = 0; i < 10; i++) {
    wheel(ribbonLeft + 260, 36, 1);
}
check(personal.run("ribbonZoom") === 7, "the title ribbon did not zoom in or exceeded its upper bound");
for (let i = 0; i < 10; i++) {
    wheel(ribbonLeft + 260, 36, -1);
}
check(personal.run("ribbonZoom") === 0, "the title ribbon did not zoom out or exceeded its lower bound");
personal.click("main");
solveStep(personal);
const zoomBeforePractice = personal.run("ribbonZoom");
wheel(ribbonLeft + 100, 12, 1);
check(personal.run("ribbonZoom") === zoomBeforePractice + 1 && personal.run("step") === 1,
    "the practice ribbon did not zoom or moved the practice step");

// Full preview starts at the beginning and reaches the final note, even
// with several bars of rests and a sustained note. Practice stays put.
check(personal.run("mainAction()") === "ЦЕЛИКОМ", "the full practice preview control was not offered");
personal.sent.length = 0;
personal.click("main");
const previewStarted = personal.time;
check(noteOns(personal) === "60" && personal.run("tunePlay.scope === 'full' && mainAction() === 'СТОП'"),
    "the full preview did not start at the first note and switch to Stop");
const remainingStarts = playOut([personal]).map((at) => at - previewStarted);
check(remainingStarts.join() === "500,1250,3500,7000", "the full preview changed the timing of the internal rests: " + remainingStarts);
check(noteOns(personal) === "60 62 64 67 69" && noteOffs(personal) === noteOns(personal),
    "the composition was cut off or left a note sounding");
check(personal.run("phase === 'run' && step === 1 && mainAction() === 'ЦЕЛИКОМ'"),
    "finishing the preview advanced practice or did not restore the full preview control");

// The other control plays the selected fragment, initially the first two bars.
personal.sent.length = 0;
personal.click("free");
const fragmentStarted = personal.time;
check(noteOns(personal) === "60" && personal.run("tunePlay.scope === 'fragment' && tunePlay.to === tuneStop(0)"),
    "the default fragment did not start at the selection's first note and stop at the two-bar boundary");
check(playOut([personal]).map((at) => at - fragmentStarted).join() === "500,1250,3500"
    && noteOns(personal) === "60 62 64 67" && noteOffs(personal) === noteOns(personal)
    && personal.time - fragmentStarted === 4000 && personal.run("!tunePlay && step === 1"),
    "the fragment did not play through the two-bar boundary and preserve the current step");

// The same control stops its own preview; the other switches preview range.
personal.sent.length = 0;
personal.click("main");
personal.click("main");
check(noteOns(personal) === "60" && noteOffs(personal) === "60" && personal.tasks.length === 0
    && personal.run("!tunePlay && step === 1 && mainAction() === 'ЦЕЛИКОМ'"),
    "the full preview Stop did not cancel the remaining notes and preserve the current step");
personal.sent.length = 0;
personal.click("main");
personal.click("free");
check(noteOns(personal) === "60 60" && noteOffs(personal) === "60" && personal.run("tunePlay.scope === 'fragment' && step === 1"),
    "using the fragment control during full preview did not switch range and release the first note");
personal.click("free");
check(noteOffs(personal) === "60 60" && personal.tasks.length === 0 && personal.run("!tunePlay && step === 1"),
    "the fragment Stop did not release the current note and cancel the remaining notes");

// Drag the timeline brackets through the Max mouse callbacks. The selected
// beats can include rests. Whole playback always uses the entire tune.
const editing = createTrainer(false);
editing.click("compositions");
openTune(editing, "compositions/3", false);
const selectedRange = (t) => t.run("activeFragment && activeFragment.from + ':' + activeFragment.to");
const fragmentBounds = (t) => t.run("activeFragment.start / current.rhythm + ':' + activeFragment.end / current.rhythm");
check(selectedRange(editing) === "0:4" && fragmentBounds(editing) === "0:8",
    "the first two bars should be selected on opening the song");
const ribbonGeometry = (t) => t.run("(function () {"
    + " var rect = ribbonArea(), view = ribbonView(rect);"
    + " return { rect: rect, origin: view.origin, grid: ribbonGridUnits(view) / current.rhythm, handles: fragmentHandles(rect, view),"
    + " start: ribbonX(rect, view, activeFragment.start), end: ribbonX(rect, view, activeFragment.end) };"
    + " }())");
const beatX = (t, beat) => t.run("ribbonX(ribbonArea(), ribbonView(ribbonArea()), current.rhythm * " + beat + ")");
const ribbonStrokes = (t) => t.run("(function () {"
    + " var oldPx = px, strokes = [];"
    + " px = function (x, y, w, h, colour) { strokes.push([x, y, w, h, colour]); };"
    + " try { drawRibbon(ribbonArea()); } finally { px = oldPx; }"
    + " return strokes;"
    + " }())");
const dragRibbon = (t, from, to, y) => {
    t.time += 500;
    t.box.onclick(from, y, 1);
    t.box.ondrag(to, y, 1);
    t.box.ondrag(to, y, 0);
    t.box.paint();
};
let geometry = ribbonGeometry(editing);
const middleY = geometry.rect[1] + Math.floor(geometry.rect[3] / 2);
const middleX = geometry.rect[0] + Math.floor(geometry.rect[2] / 2);
for (let i = 0; i < 6; i++) {
    editing.box.onwheel(middleX, middleY, 0, 1);
}
geometry = ribbonGeometry(editing);
check(geometry.grid === 0.125, "the finest zoom should offer eighth-beat divisions");
check(geometry.end > geometry.rect[0] + geometry.rect[2]
    && geometry.handles[1] < geometry.rect[0] + geometry.rect[2],
    "an off-screen fragment end did not keep a bracket inside the visible ribbon");
dragRibbon(editing, geometry.handles[1], geometry.handles[1] + 1, middleY);
check(fragmentBounds(editing) === "0:8" && ribbonGeometry(editing).origin > geometry.origin,
    "grabbing the clipped end bracket and dragging outward moved the end backward");
openTune(editing, "compositions/3", false);
geometry = ribbonGeometry(editing);
dragRibbon(editing, middleX, middleX - 86, middleY);
check(ribbonGeometry(editing).origin > geometry.origin && fragmentBounds(editing) === "0:8",
    "dragging the ribbon background did not reveal later notes or changed the selected fragment");
geometry = ribbonGeometry(editing);
check(geometry.start < geometry.rect[0] && geometry.handles[0] > geometry.rect[0],
    "an off-screen fragment start did not keep a bracket inside the visible ribbon");
dragRibbon(editing, geometry.handles[0], geometry.handles[0] - 1, middleY);
check(fragmentBounds(editing) === "0:8" && ribbonGeometry(editing).origin < geometry.origin,
    "grabbing the clipped start bracket and dragging outward moved the start forward");
for (let i = 0; i < 8; i++) {
    editing.box.onwheel(middleX, middleY, 0, -1);
}
geometry = ribbonGeometry(editing);
check(geometry.end < geometry.rect[0] + geometry.rect[2] - 4
    && Math.abs(geometry.end - geometry.handles[1]) <= 2, "zooming out did not reveal the actual end boundary");
const gridStrokes = (t) => {
    const { rect } = ribbonGeometry(t);
    return ribbonStrokes(t).filter(([x, y, w, h]) =>
        x > rect[0] && x < rect[0] + rect[2] - 1 && w === 1 && y + h === rect[1] + rect[3] - 1
    );
};
const wideTicks = gridStrokes(editing).map(([x]) => x);
check(geometry.grid === 4 && wideTicks.includes(beatX(editing, 4)) && !wideTicks.includes(beatX(editing, 2)),
    "the widest zoom should draw bar lines without beat lines");
dragRibbon(editing, geometry.handles[1], beatX(editing, 4), middleY);
check(fragmentBounds(editing) === "0:4", "dragging at the widest zoom did not snap to a bar line");
for (let i = 0; i < 5; i++) {
    editing.box.onwheel(geometry.rect[0] + 2, middleY, 0, 1);
}
geometry = ribbonGeometry(editing);
const closeTicks = new Map(gridStrokes(editing).map(([x, , , height]) => [x, height]));
const beatHeight = (beat) => closeTicks.get(beatX(editing, beat));
check(geometry.grid === 0.25 && [0.25, 0.5, 0.75].every((beat) => beatHeight(beat) > 0 && beatHeight(beat) < beatHeight(1))
    && beatHeight(1) < beatHeight(4), "zooming in should paint progressively taller subdivision, beat and bar lines");
dragRibbon(editing, geometry.handles[1], beatX(editing, 4.5) + 2, middleY);
geometry = ribbonGeometry(editing);
dragRibbon(editing, geometry.handles[0], beatX(editing, 0.75) - 2, middleY);
check(fragmentBounds(editing) === "0.75:4.5" && selectedRange(editing) === "1:3",
    "the two brackets did not snap to nearby grid lines in rests");

editing.sent.length = 0;
editing.click("restart");
playOut([editing]);
check(noteOns(editing) === "60 62 64 67 69" && noteOffs(editing) === noteOns(editing)
    && selectedRange(editing) === "1:3", "whole playback obeyed or modified the fragment trim");
editing.sent.length = 0;
editing.click("free");
const trimmedStarted = editing.time;
check(noteOns(editing) === "62" && editing.run("ribbonView(ribbonArea()).at === 1"),
    "the selected fragment did not immediately sound and display its first note");
const trimmedStarts = playOut([editing]).map((at) => at - trimmedStarted);
check(trimmedStarts.join() === "750" && noteOns(editing) === "62 64" && noteOffs(editing) === noteOns(editing)
    && editing.time - trimmedStarted === 1750 && fragmentBounds(editing) === "0.75:4.5",
    "fragment playback changed the internal spacing, closing rest or stored brackets");

editing.sent.length = 0;
editing.click("loopFragment");
check(editing.run("fragmentLoop && !tunePlay") && !editing.tasks.length && editing.sent.length === 0,
    "arming the loop started playback on its own");
const clickSoon = (t, button) => {
    const rect = t.run("BUTTONS." + button);
    t.time += 35;
    t.box.onclick(rect[0] + 3, rect[1] + 3, 1);
};
clickSoon(editing, "free");
const loopStarted = editing.time;
check(noteOns(editing) === "62" && editing.run("tunePlay && tunePlay.loopMs === 1875"),
    "the fragment loop did not start immediately or lost the exact loop duration");
const loopStarts = playOut([editing], 4).map((at) => at - loopStarted);
check(loopStarts.join() === "750,1875,2625,3750" && noteOns(editing) === "62 64 62 64 62"
    && editing.run("tunePlay.scope === 'fragment' && phase === 'intro'"),
    "looping did not repeat both rests and notes on the selected time grid");
editing.click("free");
check(editing.run("fragmentLoop && !tunePlay && phase === 'intro'") && !editing.tasks.length && noteOffs(editing) === noteOns(editing),
    "stopping a fragment preview disarmed the loop or left a note or task running");
editing.sent.length = 0;
editing.click("restart");
playOut([editing]);
check(editing.run("fragmentLoop && !tunePlay") && noteOns(editing) === "60 62 64 67 69"
    && noteOffs(editing) === noteOns(editing),
    "whole playback repeated or changed the persistent loop setting");

editing.sent.length = 0;
editing.click("main");
const pointsBeforePractice = editing.run("progress.points");
check(editing.run("fragmentLoop && phase === 'run' && step === 1 && !tunePlay") && editing.sent.length === 0,
    "starting practice disarmed the loop, started sounding, or skipped the selected first note");
for (let round = 0; round < 3; round++) {
    solveStep(editing);
    check(editing.run("phase === 'run' && step === 2"), "looped practice did not advance to the selected final note");
    editing.press([64]);
    editing.release([64]);
    check(editing.run("phase === 'run' && step === 1 && fragmentLoop && !tunePlay && !progress.done[current.id]")
        && editing.run("progress.points") === pointsBeforePractice,
        "manual practice did not wrap silently to its first note, or a repetition awarded full-song credit");
}
solveStep(editing);
editing.sent.length = 0;
editing.click("free");
check(editing.run("step === 2 && tunePlay.loopMs > 0") && noteOns(editing) === "62",
    "starting an armed preview moved the practice cursor or did not loop the selection");
editing.click("loopFragment");
check(editing.run("!fragmentLoop && !tunePlay && phase === 'run' && step === 2") && !editing.tasks.length
    && noteOffs(editing) === "62", "disarming the active loop left a note or timer running, or moved the practice cursor");
solveStep(editing);
check(editing.run("phase === 'done' && step === 3 && !progress.done[current.id]"),
    "disarmed practice did not finish its current round cleanly at the selected end");

// The toggle belongs to the mode, not to one song. A single-note song can
// loop on repeated presses of the same key until the player disarms it.
editing.click("loopFragment");
editing.click("prev");
check(editing.run("current.id === 'compositions/2' && fragmentLoop") && selectedRange(editing) === "0:1",
    "switching songs shared the old trim or dropped the session's loop setting");
editing.click("loopFragment");
editing.click("loopFragment");
clickSoon(editing, "main");
check(editing.run("fragmentLoop && phase === 'run' && !tunePlay"), "the loop checkbox blocked an immediate Start click");
for (let round = 0; round < 3; round++) {
    editing.press([72]);
    editing.release([72]);
    check(editing.run("phase === 'run' && step === 0 && !tunePlay && !progress.done[current.id]"),
        "the same note should practice repeatedly without a silent wrap awarding song credit");
}
editing.click("loopFragment");
solveStep(editing);
check(editing.run("phase === 'done' && progress.done[current.id] > 0"),
    "disarming a one-note loop did not let a final normal practice round complete");
editing.click("next");
check(fragmentBounds(editing) === "0.75:4.5" && selectedRange(editing) === "1:3",
    "returning to the original song discarded its edited fragment");
editing.click("loopFragment");
check(editing.run("fragmentLoop"), "the loop could not be rearmed before leaving the compositions mode");
files[fileName] = JSON.stringify({ ...library, "duke-nukem": {
    ...library["duke-nukem"],
    notes: library["duke-nukem"].notes.map((note, index) => index === 1 ? { ...note, pitch: 63 } : note),
} });
editing.click("compositions");
editing.click("compositions");
check(fragmentBounds(editing) === "0:8" && selectedRange(editing) === "0:4" && editing.run("!fragmentLoop"),
    "reopening compositions retained an old loop toggle or an obsolete fragment for replaced MIDI");
files[fileName] = JSON.stringify(library).padStart(66000, " ");

// A range wholly inside a rest can still be drawn and edited.
const silent = createTrainer(false);
silent.click("compositions");
openTune(silent, "compositions/3", false);
geometry = ribbonGeometry(silent);
dragRibbon(silent, geometry.handles[1], beatX(silent, 7), middleY);
geometry = ribbonGeometry(silent);
dragRibbon(silent, geometry.handles[0], beatX(silent, 4.5), middleY);
check(fragmentBounds(silent) === "4.5:7" && selectedRange(silent) === "3:3",
    "a silent range miscounted the note at its exclusive end or could not be selected");
const shade = silent.run("FRAGMENT_SHADE");
check(ribbonStrokes(silent).some(([x, , w, , colour]) =>
    colour === shade && x === beatX(silent, 4.5) && x + w === beatX(silent, 7)),
    "the silent range was not shaded between both bracket positions");
silent.click("main");
check(silent.run("phase === 'intro' && !tunePlay"), "Start launched an empty practice session");
silent.sent.length = 0;
silent.click("free");
check(silent.run("!tunePlay") && silent.tasks.length === 0 && silent.sent.length === 0,
    "playing a silent range scheduled notes or a silent timer");
silent.click("loopFragment");
silent.click("free");
check(silent.run("fragmentLoop && !tunePlay") && silent.tasks.length === 0 && silent.sent.length === 0
    && fragmentBounds(silent) === "4.5:7", "attempting to loop a silent range scheduled work or changed the selection");

const continuation = createTrainer(false);
continuation.click("compositions");
openTune(continuation, "compositions/3", false);
geometry = ribbonGeometry(continuation);
dragRibbon(continuation, geometry.handles[1], beatX(continuation, 1), middleY);
for (let i = 0; i < 2; i++) {
    continuation.box.onwheel(geometry.rect[0] + 2, middleY, 0, 1);
}
geometry = ribbonGeometry(continuation);
dragRibbon(continuation, geometry.handles[0], beatX(continuation, 0.25), middleY);
check(fragmentBounds(continuation) === "0.25:1" && selectedRange(continuation) === "1:1",
    "an overlapping note was included in practice despite starting outside the range");
continuation.click("free");
const continuationStarted = continuation.time;
check(noteOns(continuation) === "60", "preview omitted the sustained note crossing the left bracket");
playOut([continuation]);
check(continuation.time - continuationStarted === 375 && noteOns(continuation) === "60" && noteOffs(continuation) === "60",
    "preview did not clip the sustained note to the selection or included the note at the right bracket");

personal.click("compositions");
files[fileName] = "{";
personal.click("compositions");
openTune(personal, "compositions/1", true);
check(personal.run("phase === 'intro' && steps.length === 0"),
    "a damaged library retained stale notes or prevented opening the catalog");

// The small pointer beside the device can keep the library on a private disk.
const privatePath = "C:/private music/smk_compositions.json";
files[SAVE_DIR + "smk_compositions_path.txt"] = privatePath + "\n";
files[privatePath] = JSON.stringify(library);
personal.click("compositions");
personal.click("compositions");
openTune(personal, "compositions/1", false);
check(personal.run("current.tempo === 137 && canListen()"), "the trainer did not find the personal library through its path file");

// The selected-clip fallback still checks the requested title and clip bounds.
wipeDisk();
const songs = createTrainer(true);
songs.run("progress.done = { 'start/0': 100 }; recount();");
const onTrack = clipWithTune(songs.live, 1);
onTrack.name = "Firestarter";
onTrack.is_midi_clip = 1;
const selectedClip = "live_set view detail_clip";
const firestarterId = "compositions/4";
const stillWaiting = (why) => {
    songs.box.paint();
    check(songs.run("phase") === "intro" && tuneOf(songs).length === 0 && songs.run("progress.points") === 100, why);
};
openTune(songs, firestarterId, true);
stillWaiting("a matching clip on the track was accepted without selection");
songs.live[selectedClip] = { name: "Omen", is_midi_clip: 1, notes: [] };
addNote(songs.live[selectedClip], 70, 0, 1);
songs.click("main");
stillWaiting("an unrelated selected clip was accepted for Firestarter");
songs.live[selectedClip] = { name: "Firestarter", is_midi_clip: 0 };
songs.click("main");
stillWaiting("an audio clip was accepted for Firestarter");
songs.live[selectedClip] = { name: ["The", "Prodigy:", "Firestarter"], is_midi_clip: 1, start_marker: 16, end_marker: 18, notes: [] };
addNote(songs.live[selectedClip], 60, 0, 1);
addNote(songs.live[selectedClip], 72, 18, 1);
songs.click("main");
stillWaiting("hidden notes outside the MIDI clip's markers started a lesson");
addNote(songs.live[selectedClip], 65, 16.25, 1);
addNote(songs.live[selectedClip], 74, 17, 2);
songs.click("main"); // retry after a selection change, without turning the page
check(songs.run("phase === 'run' && steps[0].at / current.rhythm === 0.25")
    && tuneOf(songs).map((s) => s.pitch).join(" ") === "65 74" && fragmentBounds(songs) === "0:2",
    "START did not refresh the selected Firestarter clip or preserve silence relative to its markers");
check(songs.run("steps[1].sound / current.rhythm === 1 && tuneEnd() / current.rhythm === 2"),
    "the last sustained note stretched the selected Live clip past its end marker");
songs.sent.length = 0;
songs.click("main");
const liveStarted = songs.time;
check(noteOns(songs) === "65", "whole playback waited before the first note in the Live clip");
const liveBeat = 60000 / songs.run("current.tempo");
const liveStarts = playOut([songs]).map((time) => time - liveStarted);
check(liveStarts.length === 1 && Math.abs(liveStarts[0] - 0.75 * liveBeat) < 0.01
    && Math.abs(songs.time - liveStarted - 1.75 * liveBeat) < 0.01 && noteOffs(songs) === "65 74",
    "whole playback did not honor the selected Live clip's start and end markers");
solveStep(songs);
solveStep(songs);
check(songs.run("phase") === "done" && songs.run("progress.done['compositions/4'] > 0"), "playing the selected clip did not complete its named lesson");
const earnedForSong = songs.run("progress.points");
openTune(songs, "compositions/5", true);
songs.press([65]);
songs.releaseAll();
check(songs.run("phase") === "intro" && tuneOf(songs).length === 0 && songs.run("progress.points") === earnedForSong
      && !songs.run("progress.done['compositions/5']"), "the Firestarter clip or its score carried over into Omen");
songs.live[selectedClip] = { name: "Firestarter", is_midi_clip: 1, notes: [] };
for (let i = 0; i < 205; i++) {
    addNote(songs.live[selectedClip], i === 204 ? 83 : 60, i * 0.5, 0.25);
}
openTune(songs, firestarterId, true);
check(tuneOf(songs).length === 205 && tuneOf(songs)[204].pitch === 83,
    "a long named composition clip was capped at the own-melody lesson limit");
check(!standalone.astray && !personal.astray && !editing.astray && !songs.astray,
    "a compositions control or fragment bracket was drawn outside the device bounds");

// Import uses the device's native dialog and keeps the decoded personal
// melody in the library, even after the original MIDI file is removed.
wipeDisk();
const midiPath = "C:/MIDI Files/Evening Study.mid";
const badMidiPath = "C:/MIDI Files/Bad Data.mid";
const importedStore = SAVE_DIR + "smk_imported_midis.jsonl";
files[midiPath] = smf0;
files[badMidiPath] = Buffer.from("not a MIDI file");
const importing = createTrainer(false);
importing.click("importMidi");
importing.box.import_midi(midiPath);
check(importing.midiDialog.length === 0 && importing.run("!inCompositions() && current.id === 'start/0'")
    && !files[importedStore], "a MIDI import was allowed outside the compositions mode");
importing.click("compositions");
importing.click("importMidi");
check(importing.midiDialog.length === 1 && importing.midiDialog[0].join() === "bang",
    "the visible import control did not open the native MIDI chooser");
importing.box.import_midi(midiPath);
importing.box.paint();
const importedSong = importing.run("current.song");
check(importing.run("current.imported === true && phase === 'intro' && current.tempo === 100 && /EVENING STUDY/i.test(current.title)")
    && typeof importedSong === "string" && tuneOf(importing).map((s) => s.pitch).join(" ") === "60 64"
    && !!files[importedStore], "a valid MIDI from the chooser did not create and save a playable personal composition");
const persistedBeforeError = files[importedStore];
importing.box.import_midi("");
importing.box.import_midi(badMidiPath);
importing.box.paint();
check(importing.run("current.song") === importedSong && files[importedStore] === persistedBeforeError
    && importing.run("phase === 'intro'"), "canceling or importing damaged data changed the personal library");
files[importedStore] += '{"id":"imported/';
files[midiPath] = smf1;
importing.box.import_midi(midiPath);
check(importing.run("current.song") === importedSong && importing.run("current.tempo === 80 && COMPOSITIONS.filter(function (item) { return item.imported; }).length === 1")
    && tuneOf(importing).map((s) => s.pitch).join(" ") === "72 76",
    "reimporting an updated file created a duplicate entry or left the old melody");
delete files[midiPath];
const reloadedImport = createTrainer(false);
reloadedImport.click("compositions");
for (let i = 0; i < expectedSongs.length; i++) {
    reloadedImport.click("next");
}
check(reloadedImport.run("current.song") === importedSong && reloadedImport.run("current.imported && canListen()")
    && tuneOf(reloadedImport).map((s) => s.pitch).join(" ") === "72 76",
    "a fresh device could not recover the saved melody after a partial library record and removal of the original MIDI");
check(fragmentBounds(reloadedImport) === "0:4", "reopening imported MIDI lost the duration saved from its end marker");
reloadedImport.click("restart");
const importStarted = reloadedImport.time;
check(noteOns(reloadedImport) === "72" && reloadedImport.run("steps[0].at / current.rhythm === 0.5"),
    "whole-file playback failed to start immediately or changed the imported onset");
const importStarts = playOut([reloadedImport]).map((at) => at - importStarted);
check(importStarts.join() === "750" && reloadedImport.time - importStarted === 2625
    && noteOns(reloadedImport) === "72 76" && noteOffs(reloadedImport) === noteOns(reloadedImport)
    && reloadedImport.run("!tunePlay && phase === 'intro'"),
    "whole-file playback lost the imported timing, notes or final silence");

// Keep new imports beside the resolved personal library, too, so a pointer
// to a private folder does not store its MIDI data next to the device.
files[SAVE_DIR + "smk_compositions_path.txt"] = privatePath + "\n";
files[privatePath] = JSON.stringify(library);
const midiExtensionPath = "C:/MIDI Files/Morning Study.midi";
const longMidiTrack = [];
for (let i = 0; i < 2505; i++) {
    const pitch = 64 + (i % 2) * 3;
    longMidiTrack.push(0, 0x90, pitch, 100, 48, 0x80, pitch, 0);
}
files[midiExtensionPath] = standardMidi(0, [longMidiTrack]);
const externalImport = createTrainer(false);
externalImport.click("compositions");
const alongsideDevice = files[importedStore];
externalImport.box.import_midi(midiExtensionPath);
externalImport.box.paint();
check(externalImport.run("current.imported && canListen() && steps.length === 2505") && !!files["C:/private music/smk_imported_midis.jsonl"]
    && files[importedStore] === alongsideDevice,
    "a multi-chunk MIDI import was truncated or was not saved beside the resolved personal library");
const externalReload = createTrainer(false);
externalReload.click("compositions");
externalReload.run("selectLesson(COMPOSITIONS[COMPOSITIONS.length - 1])");
check(externalReload.run("current.imported && canListen() && steps.length === 2505"),
    "the multi-chunk personal library record could not be played after reopening");
check(!importing.astray && !reloadedImport.astray && !externalImport.astray,
    "the import screen or the reopened personal card drew outside the device bounds");

// An indexed library lives beside the active private JSON. Only the selected
// MIDI is read, so a thousand entries can be browsed without parsing them all.
const bankDir = "C:/private music/smk_catalog/";
const bankRows = Array.from({ length: 1014 }, (_, n) => ({
    id: "entry-" + n, category: "Этюды", categoryEn: "Studies",
    artist: "Author " + n % 17, name: "Study " + n, aliases: n === 1013 ? "Север" : ""
}));
const bankTarget = bankRows[1013];
bankTarget.alsoIn = { category: "Игры", categoryEn: "Games", artist: "Arcade" };
bankRows[0].alsoIn = { category: "Игры", artist: {} };
bankRows[1].alsoIn = { category: "Этюды", categoryEn: "Studies", artist: "Author 1" };
files[bankDir + "index.json"] = JSON.stringify(bankRows.concat([null, bankTarget,
    { ...bankTarget, id: "../outside" }, { ...bankTarget, id: "bad", artist: {} }]));
files[bankDir + bankTarget.id + ".mid"] = smf1;
const indexed = createTrainer(false);
indexed.click("compositions");
check(indexed.run("COMPOSITIONS.length === 1028 && COMPOSITIONS[1027].imported && " +
    "COMPOSITIONS.every(function (s, i) { return s.index === i && (!s.catalog || !s.data); })"),
    "catalog entries, malformed rows or the existing import were counted incorrectly");
indexed.click("catalog");
indexed.run("catalogMenu.category = lang === 'en' ? 'GAMES' : 'ИГРЫ'; " +
    "catalogMenu.artist = 'ARCADE'; catalogMenu.query = 'СЕВЕР'; filterCatalog(false);");
check(indexed.run("catalogMenu.columns[1].items.length === 1 && catalogMenu.columns[1].items[0].count === 1 && " +
    "catalogMenu.columns[2].items.length === 1 && catalogMenu.columns[2].items[0].item === COMPOSITIONS[1026]"),
    "secondary listing did not resolve to the existing card under the alternate section and artist");
indexed.run("catalogMenu.category = lang === 'en' ? 'STUDIES' : 'ЭТЮДЫ'; filterCatalog(false);");
check(indexed.run("!catalogMenu.columns[2].items.length && catalogMenu.columns[1].total === 1014"),
    "secondary artist leaked into the original section or a repeated listing was counted twice");
indexed.run("catalogMenu.category = catalogMenu.artist = ''; catalogMenu.query = 'ARCADE'; filterCatalog(false);");
check(indexed.run("catalogMenu.columns[2].items.length === 1 && catalogMenu.columns[0].items[1].count === 1014"),
    "search by alternate artist lost a song or duplicated it");
indexed.run("catalogMenu.query = 'СЕВЕР STUDY'; filterCatalog(false);");
indexed.box.paint();
check(indexed.run("catalogMenu.columns[2].items.length === 1 && !catalogMenu.columns[2].items[0].item.data"),
    "mixed-language catalog search failed or opened the file too early");
indexed.time += 500;
indexed.run("onclick(catalogMenu.columns[2].x + 6, CATALOG_TOP + 3)");
indexed.box.paint();
check(indexed.run("!catalogMenu && current.id === 'catalog/entry-1013' && current.tempo === 80 && canListen()")
    && tuneOf(indexed).map((s) => s.pitch).join() === "72,76", "catalog selection lost the MIDI or tempo");
indexed.click("restart");
playOut([indexed]);
check(noteOns(indexed) === "72 76" && noteOffs(indexed) === "72 76", "catalog preview lost notes");
indexed.click("compositions");
files[bankDir + "index.json"] = JSON.stringify([bankTarget, bankRows[0]]);
indexed.click("compositions");
check(indexed.run("current.id === 'catalog/entry-1013' && current.index === 13 && COMPOSITIONS.length === 16"),
    "reordering the index lost the last song, duplicated songs or lost a personal import");
indexed.click("next");
check(indexed.run("!canListen() && steps.length === 0"), "a missing catalog file played the previous melody");
files[bankDir + "entry-0.mid"] = smf0;
indexed.click("main");
check(indexed.run("steps.length === 2 && current.tempo === 100"), "a repaired file could not be reopened");
indexed.click("next");
check(indexed.run("current.imported && current.index === 15 && steps.length === 2505") && !indexed.astray,
    "a catalog update broke navigation to the native import or drew outside the panel");
indexed.run("for (var n = 0; n < 1700; n++) { progress.done['catalog/large-test-' + n] = 10; " +
    "progress.reps['catalog/large-test-' + n] = 2; } saveProgress()");
check(indexed.run("readProgress().reps['catalog/large-test-1699'] === 2"),
    "a library with over 60 KB of progress did not survive the save/load cycle");
wipeDisk();
Object.assign(files, diskBeforeSongs);

// Every character used anywhere has a glyph, so nothing falls back to "?".
const missing = run(`(function () {
    var texts = ["СТАРТ ДАЛЬШЕ ГОТОВО ПОСЛУШАТЬ ЗАНОВО ★ → % ?", "ВЕРСИЯ " + VERSION, "СВОБОДНО УРОКИ ГАММА АККОРД СТИЛЬ НАСТРОЕНИЕ ОПОРНЫЕ: КРАСКА ЛАДА: МИМО КУДА ИДТИ ТЕМП СТИЛЯ: ТОНИКА: ЩЁЛКНИ НОТУ НА КРУГЕ ДАЛЬШЕ: ABLETON НЕ ВИДЕН: СОВЕТ ПО СТИЛЮ СЦЕН ЛЕНТА ° + КОМБО СОВЕТ ЩЁЛКНИ: ДАЛЬШЕ ЗАДАНИЕ: НАЖМИ ЕСТЬ! X2! -5", STYLES.map(function (s) { return caps([s.name, s.drums || "", s.bass || "", s.chords || "", s.melody || ""].concat(s.play).join(" ")); }).join(" "), MOODS.map(function (m) { return caps(m[0] + ": " + m[1]) + " " + m[2]; }).join(" "), caps(nextStep({ api: true, tempo: 1, has: {}, empty: {} }, STYLES[0])), "ПУТЬ: ИЗ УРОКОВ СТУПЕНЬ ПРОЙДЕНА. СЛЕДУЮЩЕЙ НЕ ХВАТАЕТ ОЧКОВ: ПОВТОРИ УРОКИ БЕЗ ОШИБОК ИЛИ ЗАГЛЯНИ В ТРЕНИРОВКИ. ЭТО БЫЛ ПОСЛЕДНИЙ УРОК ПУТИ. ТЫ ПРОШЁЛ ВСЁ!"], seen = {}, missing = [];
    var pages = LESSONS.concat(COMPOSITIONS);
    for (var i = 0; i < pages.length; i++) {
        var item = pages[i];
        texts.push(item.title, item.why, item.hint, item.task || "");
        var list = buildSteps(item);
        for (var k = 0; k < list.length; k++) { texts.push(list[k].label, list[k].sub || "", list[k].sub2 || "", list[k].text || ""); }
    }
    for (var g = 0; g < GROUPS.length; g++) { texts.push(GROUPS[g].title); }
    for (var name in BANNERS) { texts.push(BANNERS[name]); }
    texts.push(NOTE_RU.join(""), KEY_RU.join(""));
    for (var t = 0; t < texts.length; t++) {
        for (var c = 0; c < texts[t].length; c++) {
            var ch = texts[t].charAt(c);
            if (ch !== " " && !GLYPHS[ch] && !GLYPHS[ch.toUpperCase()] && !seen[ch]) { seen[ch] = true; missing.push(ch); }
        }
    }
    return missing.join("");
}())`);
check(missing === "", "no glyph for: " + missing);

console.log("ok: " + groups.length + " stages, " + played + " lessons played, " + saved.points + " points, "
    + (trainer.rectangles + free.rectangles) + " rectangles drawn");
