// Standard MIDI file import for Max's ES5 jsui. All times returned by
// parseMidiFile are in quarter notes, just as in import_compositions.py.
var parseMidiFile = (function () {
    function Reader(bytes, start, end) {
        this.bytes = bytes;
        this.pos = start;
        this.end = end;
    }

    Reader.prototype.byte = function () {
        if (this.pos >= this.end) {
            throw new Error("Truncated MIDI event");
        }
        var value = this.bytes[this.pos++];
        if (typeof value !== "number" || (value & 255) !== value) {
            throw new Error("Invalid MIDI byte");
        }
        return value;
    };

    Reader.prototype.number = function (size) {
        var value = 0;
        for (var i = 0; i < size; i++) {
            value = value * 256 + this.byte();
        }
        return value;
    };

    Reader.prototype.varlen = function () {
        var value = 0;
        for (var i = 0; i < 4; i++) {
            var b = this.byte();
            value = value * 128 + (b & 127);
            if (b < 128) {
                return value;
            }
        }
        throw new Error("Invalid MIDI variable-length integer");
    };

    Reader.prototype.take = function (size) {
        var start = this.pos;
        if (size > this.end - start) {
            throw new Error("Truncated MIDI chunk");
        }
        this.pos += size;
        return new Reader(this.bytes, start, this.pos);
    };

    function trackName(data) {
        var raw = "", encoded = "";
        while (data.pos < data.end) {
            var b = data.byte();
            raw += String.fromCharCode(b);
            encoded += "%" + ("0" + b.toString(16)).slice(-2);
        }
        try {
            raw = decodeURIComponent(encoded);
        } catch (badEncoding) {
            // Older sequencers may write a single-byte instrument or track name.
        }
        return raw.replace(/^[\x00 ]+|[\x00 ]+$/g, "");
    }

    function readTrack(data, parts, tempos) {
        var tick = 0, running = 0;
        var channels = [], programs = [], names = [];
        var firstPart = parts.length;
        while (data.pos < data.end) {
            tick += data.varlen();
            var first = data.byte();
            if (first === 255) {
                var type = data.byte();
                var meta = data.take(data.varlen());
                running = 0;
                if (type === 47) {
                    if (meta.end !== meta.pos) {
                        throw new Error("Invalid MIDI end-of-track event");
                    }
                    break;
                }
                if (type === 3 || type === 4) {
                    var name = trackName(meta);
                    if (name && names.indexOf(name) < 0) {
                        names.push(name);
                    }
                } else if (type === 81) {
                    if (meta.end - meta.pos !== 3) {
                        throw new Error("Invalid MIDI tempo event");
                    }
                    var tempo = meta.number(3);
                    if (!tempo) {
                        throw new Error("Invalid zero MIDI tempo");
                    }
                    tempos.push({ tick: tick, value: tempo });
                }
                continue;
            }
            if (first === 240 || first === 247) {
                data.take(data.varlen());
                running = 0;
                continue;
            }
            if (first >= 128) {
                if (first >= 240) {
                    throw new Error("Unexpected MIDI system status");
                }
                running = first;
                first = data.byte();
            } else if (!running) {
                throw new Error("Missing MIDI running status");
            }
            var kind = running >> 4, ch = running & 15;
            var second = kind === 12 || kind === 13 ? 0 : data.byte();
            if (first >= 128 || second >= 128) {
                throw new Error("Invalid MIDI channel data");
            }
            if (kind === 12) {
                programs[ch] = first;
            }
            if (ch === 9 || (kind !== 8 && kind !== 9)) {
                continue;
            }
            var part = channels[ch];
            if (kind === 9 && second > 0) {
                if (!part) {
                    part = { notes: [], active: [], programs: [], programOrder: [] };
                    channels[ch] = part;
                    parts.push(part);
                }
                var program = programs[ch] || 0;
                if (!part.programs[program]) {
                    part.programs[program] = 0;
                    part.programOrder.push(program);
                }
                part.programs[program]++;
                var queue = part.active[first];
                if (!queue) {
                    queue = { starts: [], head: 0 };
                    part.active[first] = queue;
                }
                queue.starts.push(tick);
            } else if (part && part.active[first]) {
                var held = part.active[first];
                var at = held.starts[held.head++];
                part.notes.push([at, first, Math.max(at + 1, tick)]);
                if (held.head === held.starts.length) {
                    part.active[first] = null;
                }
            }
        }
        for (var i = firstPart; i < parts.length; i++) {
            var item = parts[i];
            item.name = names.join(" / ").toLowerCase();
            for (var pitch = 0; pitch < item.active.length; pitch++) {
                var pending = item.active[pitch];
                if (pending) {
                    for (var k = pending.head; k < pending.starts.length; k++) {
                        if (tick > pending.starts[k]) {
                            item.notes.push([pending.starts[k], pitch, tick]);
                        }
                    }
                }
            }
        }
        return tick;
    }

    // Divide the song into up to 32 windows. Counting windows with attacks
    // distinguishes the main line from a solo or a flourish near the end.
    function songRange(parts, ppq) {
        var first = Infinity, last = 0;
        for (var i = 0; i < parts.length; i++) {
            for (var j = 0; j < parts[i].notes.length; j++) {
                var note = parts[i].notes[j];
                first = Math.min(first, note[0]);
                last = Math.max(last, note[2]);
            }
        }
        var span = Math.max(1, last - first);
        return { first: first, span: span, windows: Math.max(1, Math.min(32, Math.ceil(span / (8 * ppq)))) };
    }

    function leadScore(part, range, ppq) {
        var score = 0, mainProgram = part.programOrder[0];
        if (/melod|lead|vocal|theme|мелод|вокал/.test(part.name)) {
            score += 35;
        } else if (/solo|соло|солист/.test(part.name)) {
            score += 8;
        }
        if (/bass|backing|accomp|chords?|drum|pad\b|бас|аккомп/.test(part.name)) {
            score -= 30;
        }
        for (var i = 1; i < part.programOrder.length; i++) {
            var program = part.programOrder[i];
            if (part.programs[program] > part.programs[mainProgram]) {
                mainProgram = program;
            }
        }
        if (mainProgram >= 32 && mainProgram <= 39) {
            score -= 24;
        } else if (mainProgram >= 80 && mainProgram <= 87) {
            score += 10;
        }
        var pitches = [], pitchCounts = [], mostPitch = 0;
        var times = {}, starts = [], windows = [], occupied = 0;
        for (var j = 0; j < part.notes.length; j++) {
            var note = part.notes[j];
            if (!times[note[0]]) {
                times[note[0]] = true;
                starts.push(note[0]);
            }
            var bin = Math.min(range.windows - 1, Math.floor((note[0] - range.first) * range.windows / range.span));
            if (!windows[bin]) {
                windows[bin] = true;
                occupied++;
            }
            pitchCounts[note[1]] = (pitchCounts[note[1]] || 0) + 1;
            mostPitch = Math.max(mostPitch, pitchCounts[note[1]]);
            pitches.push(note[1]);
        }
        // A repeated hit or a rigid arpeggio can occupy most of the file.
        // Give some weight to pitch changes and varied note spacing too.
        starts.sort(function (a, b) { return a - b; });
        var intervals = {}, mostInterval = 0;
        for (var s = 1; s < starts.length; s++) {
            var gap = Math.round((starts[s] - starts[s - 1]) * 24 / ppq);
            intervals[gap] = (intervals[gap] || 0) + 1;
            mostInterval = Math.max(mostInterval, intervals[gap]);
        }
        pitches.sort(function (a, b) { return a - b; });
        var mid = Math.floor(pitches.length / 2);
        var median = pitches.length % 2 ? pitches[mid] : (pitches[mid - 1] + pitches[mid]) / 2;
        score += 32 * occupied / range.windows;
        score += 20 * starts.length / pitches.length;
        score += Math.min(14, 2 * Math.log(starts.length + 1) / Math.LN2);
        score -= 20 * mostPitch / pitches.length;
        score -= 8 * mostInterval / Math.max(1, starts.length - 1);
        if (starts.length < 4) {
            score -= 25;
        }
        // With otherwise similar lines, prefer the upper middle register.
        return score - Math.min(16, Math.abs(median - 74) / 2);
    }

    function melody(notes, ppq) {
        notes.sort(function (a, b) { return a[0] - b[0] || b[1] - a[1] || b[2] - a[2]; });
        var line = [];
        for (var i = 0; i < notes.length; i++) {
            var n = notes[i], last = line[line.length - 1];
            if (last) {
                if (n[0] === last[0] || (n[1] < last[1] && n[0] + ppq / 12 < last[2])) {
                    continue;
                }
                last[2] = Math.min(last[2], n[0]);
            }
            line.push(n);
        }
        return line.map(function (n) {
            return { pitch: n[1], start_time: Math.round(n[0] / ppq * 1e6) / 1e6,
                     duration: Math.round((n[2] - n[0]) / ppq * 1e6) / 1e6 };
        });
    }

    return function (bytes) {
        if (!bytes || typeof bytes.length !== "number" || !isFinite(bytes.length)
                || bytes.length !== Math.floor(bytes.length) || bytes.length < 14) {
            throw new Error("Missing MIDI header");
        }
        var file = new Reader(bytes, 0, bytes.length);
        if (file.number(4) !== 0x4D546864) { // MThd
            throw new Error("Missing MIDI header");
        }
        var header = file.take(file.number(4));
        var format = header.number(2), tracks = header.number(2), ppq = header.number(2);
        if (format > 1 || !tracks || (format === 0 && tracks !== 1)) {
            throw new Error("Expected a format 0 or 1 MIDI file");
        }
        if (!ppq || ppq >= 32768) {
            throw new Error("Expected ticks per quarter note in the MIDI header");
        }
        var parts = [], tempos = [], endTick = 0;
        for (var track = 0; track < tracks;) {
            var id = file.number(4);
            var chunk = file.take(file.number(4));
            if (id === 0x4D54726B) { // MTrk
                endTick = Math.max(endTick, readTrack(chunk, parts, tempos));
                track++;
            }
        }
        var range = songRange(parts, ppq), best, bestScore = -Infinity;
        for (var i = 0; i < parts.length; i++) {
            if (parts[i].notes.length) {
                var score = leadScore(parts[i], range, ppq);
                if (score > bestScore) {
                    best = parts[i];
                    bestScore = score;
                }
            }
        }
        if (!best) {
            throw new Error("No melodic MIDI track with notes");
        }
        var notes = melody(best.notes, ppq);
        var firstTick = best.notes[0][0], tempoTick = -1, microseconds = 500000;
        for (var k = 0; k < tempos.length; k++) {
            var event = tempos[k];
            if (event.tick <= firstTick && event.tick >= tempoTick) {
                tempoTick = event.tick;
                microseconds = event.value;
            }
        }
        return { tempo: Math.round(60000000 / microseconds * 1000) / 1000,
                 notes: notes, durationBeats: endTick / ppq };
    };
}());
