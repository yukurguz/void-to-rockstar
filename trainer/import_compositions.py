"""Import local MIDI arrangements into the SMK Trainer's private song library.

Put <song-slug>.mid or <song-slug>.midi in an input directory. Run with
--list to see its tracks and channels, then --output to build a JSON file
from that directory. Place smk_compositions.json next to SMK Trainer.amxd.
For example:

    py trainer/import_compositions.py .personal-midi --list
    py trainer/import_compositions.py .personal-midi --select omen=3:2 --output "D:/SMK Trainer/smk_compositions.json"

Track and channel numbers start at 1, including any conductor track. Timing
is in quarter notes. For files with tempo changes, playback uses the tempo
at the start of the lead part. The source MIDI files are read in place.
"""

import argparse
from collections import Counter, defaultdict, deque
from dataclasses import dataclass, field
from io import BytesIO
import json
import os
from pathlib import Path
import re
from statistics import median
import struct
from tempfile import NamedTemporaryFile


SONGS = ("mario", "doom", "duke-nukem", "firestarter", "omen", "magic-fly",
         "just-blue", "pop-corn", "magnetic-fields", "symphony", "pulstar", "space-melody")


def read_exact(stream, size):
    data = stream.read(size)
    if len(data) != size:
        raise ValueError("truncated MIDI data")
    return data


def read_varlen(stream):
    value = 0
    for _ in range(4):
        byte = read_exact(stream, 1)[0]
        value = (value << 7) | (byte & 0x7F)
        if byte < 128:
            return value
    raise ValueError("invalid MIDI variable-length integer")


@dataclass
class Part:
    track: int
    channel: int
    name: str = ""
    notes: list = field(default_factory=list)  # (start tick, pitch, end tick)
    programs: Counter = field(default_factory=Counter)

    def lead_score(self):
        # An explicitly labelled lead beats pitch-based guesses. Below that,
        # favour a single line with enough notes over chords, bass or effects.
        label = self.name.casefold()
        score = 0
        if re.search(r"melod|lead|vocal|theme|solo|мелод|солист", label):
            score += 45
        if re.search(r"bass|backing|accomp|chords?|drum|pad\b|бас|аккомп", label):
            score -= 30
        if self.programs:
            program = self.programs.most_common(1)[0][0]
            if 32 <= program <= 39:
                score -= 24  # General MIDI basses
            elif 80 <= program <= 87:
                score += 10  # synth leads
        attacks = len({at for at, _, _ in self.notes})
        score += 20 * attacks / len(self.notes)
        score += min(16, attacks) - (25 if attacks < 4 else 0)
        score += max(-12, min(12, (median(p for _, p, _ in self.notes) - 60) / 2))
        return score


def read_track(data, track, tempos):
    stream = BytesIO(data)
    parts = {}
    active = defaultdict(deque)
    programs = [0] * 16
    names = []
    tick = 0
    running = None
    while stream.tell() < len(data):
        tick += read_varlen(stream)
        first = read_exact(stream, 1)[0]
        if first == 0xFF:
            kind = read_exact(stream, 1)[0]
            payload = read_exact(stream, read_varlen(stream))
            running = None
            if kind in (3, 4):
                name = payload.decode("utf-8", errors="replace").strip("\x00 ")
                if name and name not in names:
                    names.append(name)
            elif kind == 0x51 and len(payload) == 3 and int.from_bytes(payload, "big"):
                tempos.append((tick, int.from_bytes(payload, "big")))
            elif kind == 0x2F:
                break
            continue
        if first in (0xF0, 0xF7):
            read_exact(stream, read_varlen(stream))
            running = None
            continue
        if first < 128:
            if running is None:
                raise ValueError("data byte without running status")
            status = running
            first_data = first
        else:
            if first >= 0xF0:
                raise ValueError(f"unexpected MIDI status 0x{first:02x}")
            running = status = first
            first_data = read_exact(stream, 1)[0]
        kind, channel = status >> 4, status & 15
        second = None if kind in (12, 13) else read_exact(stream, 1)[0]
        if first_data >= 128 or (second is not None and second >= 128):
            raise ValueError("status byte in channel event data")
        if kind == 12:
            programs[channel] = first_data
        elif kind == 9 and second:
            if channel not in parts:
                parts[channel] = Part(track, channel + 1)
            parts[channel].programs[programs[channel]] += 1
            active[channel, first_data].append(tick)
        elif kind in (8, 9) and active[channel, first_data]:
            start = active[channel, first_data].popleft()
            parts[channel].notes.append((start, first_data, max(start + 1, tick)))
    # Some sequencers end the track while notes are still sounding.
    for (channel, pitch), starts in active.items():
        for start in starts:
            if tick > start:
                parts[channel].notes.append((start, pitch, tick))
    for part in parts.values():
        part.name = " / ".join(names)
    return [part for part in parts.values() if part.notes], tick


def read_midi(path, *, include_duration=False):
    """Read parts and tempos, optionally also returning the end of the file in beats."""
    with path.open("rb") as stream:
        if read_exact(stream, 4) != b"MThd":
            raise ValueError("missing MIDI header")
        size, = struct.unpack(">I", read_exact(stream, 4))
        header = read_exact(stream, size)
        if len(header) < 6:
            raise ValueError("short MIDI header")
        fmt, tracks, ppq = struct.unpack(">HHH", header[:6])
        if fmt not in (0, 1) or not tracks or (fmt == 0 and tracks != 1):
            raise ValueError("expected a format 0 or 1 MIDI file")
        if not ppq or ppq & 0x8000:
            raise ValueError("expected ticks per quarter note (SMPTE division is unsupported)")
        parts, tempos = [], []
        end_tick = 0
        track = 0
        while track < tracks:
            kind, size = struct.unpack(">4sI", read_exact(stream, 8))
            data = read_exact(stream, size)
            if kind == b"MTrk":
                track += 1
                track_parts, track_end = read_track(data, track, tempos)
                parts.extend(track_parts)
                end_tick = max(end_tick, track_end)
    result = ppq, parts, sorted(tempos, key=lambda e: e[0])
    return (*result, end_tick / ppq) if include_duration else result


def melody(part, ppq):
    # Of simultaneous notes keep the top one. Ignore lower accompaniment
    # under a sustained note, while allowing a small overlap for legato.
    line = []
    for start, pitch, end in sorted(part.notes, key=lambda n: (n[0], -n[1], -n[2])):
        if line:
            previous = line[-1]
            if start == previous[0] or (pitch < previous[1] and start + ppq / 12 < previous[2]):
                continue
            line[-1] = (previous[0], previous[1], min(previous[2], start))
        line.append((start, pitch, end))
    return [{"pitch": pitch, "start_time": round(start / ppq, 6), "duration": round((end - start) / ppq, 6)}
            for start, pitch, end in line]


def song_data(path, override, show_parts):
    ppq, parts, tempos, duration_beats = read_midi(path, include_duration=True)
    if show_parts:
        for part in parts:
            print(f"  track {part.track}, channel {part.channel}: {part.name or '(unnamed)'}, {len(part.notes)} notes")
    candidates = ([part for part in parts if (part.track, part.channel) == override] if override
                  else [part for part in parts if part.channel != 10])
    if not candidates:
        raise ValueError(f"no notes on track {override[0]}, channel {override[1]}" if override
                         else "no melodic channel with notes (use --select to override)")
    part = max(candidates, key=lambda p: p.lead_score())
    start = min(at for at, _, _ in part.notes)
    active_tempo = 500000
    for at, tempo in tempos:
        if at > start:
            break
        active_tempo = tempo
    bpm = round(60000000 / active_tempo, 3)
    notes = melody(part, ppq)
    print(f"  using track {part.track}, channel {part.channel}: {part.name or '(unnamed)'}, {len(notes)} melody notes, {bpm:g} BPM")
    if any(at > start and tempo != active_tempo for at, tempo in tempos):
        print("  later tempo changes are played at this fixed tempo")
    return {"tempo": bpm, "notes": notes, "durationBeats": duration_beats}


def selection(text):
    match = re.fullmatch(r"([a-z-]+)=(\d+):(\d+)", text)
    if not match:
        raise argparse.ArgumentTypeError("expected SONG=TRACK:CHANNEL, numbered from 1")
    slug, track, channel = match.groups()
    if slug not in SONGS or int(track) < 1 or not 1 <= int(channel) <= 16:
        raise argparse.ArgumentTypeError("unknown song or invalid track/channel")
    return slug, (int(track), int(channel))


def write_json(path, songs):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with NamedTemporaryFile("w", dir=path.parent, suffix=".tmp", encoding="utf-8", delete=False) as out:
            temporary = Path(out.name)
            json.dump(songs, out, separators=(",", ":"))
            out.write("\n")
        os.replace(temporary, path)
    finally:
        if temporary and temporary.exists():
            temporary.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, nargs="?", default=Path(".personal-midi"), help="folder containing <song-slug>.mid files")
    parser.add_argument("--output", "-o", type=Path, help="output JSON path (replaced with all songs from this input directory)")
    parser.add_argument("--select", type=selection, action="append", default=[], metavar="SONG=TRACK:CHANNEL", help="override lead selection for one song")
    parser.add_argument("--list", action="store_true", help="list available tracks and selections without writing")
    args = parser.parse_args()
    if not args.list and args.output is None:
        parser.error("pass --output or --list")
    overrides = dict(args.select)
    if len(overrides) != len(args.select):
        parser.error("more than one --select for the same song")
    if not args.source.is_dir():
        parser.error(f"input directory does not exist: {args.source}")
    paths = {}
    for path in args.source.iterdir():
        slug = path.stem.casefold()
        if path.is_file() and slug in SONGS and path.suffix.casefold() in (".mid", ".midi"):
            if slug in paths:
                parser.error(f"more than one MIDI file for {slug}: {paths[slug]} and {path}")
            paths[slug] = path
    if not paths:
        parser.error("no MIDI files named for one of: " + ", ".join(SONGS))
    if set(overrides) - paths.keys():
        parser.error("no MIDI file for selection: " + ", ".join(sorted(set(overrides) - paths.keys())))
    songs = {}
    for slug in SONGS:
        if slug in paths:
            print(f"{slug} ({paths[slug].name})")
            try:
                songs[slug] = song_data(paths[slug], overrides.get(slug), args.list)
            except (OSError, ValueError) as error:
                parser.exit(1, f"{paths[slug]}: {error}\n")
    if not args.list:
        if args.output.resolve() in (path.resolve() for path in paths.values()):
            parser.error("output would overwrite a source MIDI file")
        try:
            write_json(args.output, songs)
        except OSError as error:
            parser.exit(1, f"{args.output}: {error}\n")
        print(f"Wrote {len(songs)} songs to {args.output}")


if __name__ == "__main__":
    main()
