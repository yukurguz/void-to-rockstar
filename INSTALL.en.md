# Install SMK Trainer 0.14.0

[Русская версия](INSTALL.md) · [Download SMK Trainer (.zip)](https://github.com/yukurguz/void-to-rockstar/releases/download/v0.14.0/smk-trainer-0.14.0.zip) · [Releases](https://github.com/yukurguz/void-to-rockstar/releases)

SMK Trainer is a **Max for Live MIDI effect** for **Ableton Live 12**. You need Max for Live, included in Live Suite or available separately for Live Standard, and a MIDI keyboard that Live can see. A regular MIDI input is enough for playing lessons. The [SMK-37 kit](#optional-smk-37-kit) adds controller mappings and a Windows Bluetooth bridge.

[Keyboard range](#keyboard-range) · [Song study](#choosing-a-composition) · [Free Play](#free-play) · [Troubleshooting](#troubleshooting)

## First setup

1. Unzip `smk-trainer-0.14.0.zip`. In Live, find your User Library under **Settings → Library → Location of User Library**.
2. Copy **both** `SMK Trainer.amxd` and `smk_trainer.js` from the extracted `SMK Trainer` folder to `User Library/Presets/MIDI Effects/Max MIDI Effect/`. Keep them together in a writable folder so the trainer can save your progress.
3. Connect your keyboard. In **Settings → Link, Tempo & MIDI**, find its **input** and enable **Track**. No SMK37 script, Remote mapping or Bluetooth helper is required for standard MIDI notes.
4. Create a MIDI track. Under **MIDI From**, choose your keyboard’s port and **All Channels**. Set **Monitor** to **In**. Alternatively, set **Monitor** to **Auto** and enable the track’s **Arm** button.
5. Load an instrument on that track. In Live’s browser, open **User Library → Presets → MIDI Effects → Max MIDI Effect**. Drag **SMK Trainer** onto the track **before the instrument**. The instrument produces the sound.
6. Use **EN** or **RU** at the bottom of the lesson panel. Set the [keyboard range](#keyboard-range), open **Where to start**, press **Start** and play any key. The first step should advance and you should hear the instrument.

**Upgrading** — Replace both device files together. Keep `smk_trainer_progress.json`, your local library and its settings. Reopen the device in Live. Check the version on the panel for every copy you use.

If Live receives no notes, check [Ableton’s MIDI controller guide](https://help.ableton.com/hc/en-us/articles/360011853159-MIDI-controllers-FAQ). The [Max for Live manual](https://www.ableton.com/en/manual/max-for-live/) lists compatible Live editions.

## Keyboard range

Click the **keyboard icon and key count** next to **RU / EN**. The default is **37 keys**. Count both white and black keys, including the two endpoints.

| Keys | MIDI notes | Range |
|---|---|---|
| 12 | 60–71 | C–B, twelve chromatic notes |
| 13 | 60–72 | C–C, 1 octave |
| 25 | 48–72 | C–C, 2 octaves |
| 32 | 53–84 | F–C |
| **37** | 48–84 | C–C, 3 octaves |
| 49 | 36–84 | C–C, 4 octaves |
| 61 | 36–96 | C–C, 5 octaves |
| 73 | 24–96 | C–C, 6 octaves |
| 76 | 28–103 | E–G |
| 85 | 24–108 | C–C, 7 octaves |
| 88 | 21–108 | A–C, full piano keyboard |
| 97 | 12–108 | C–C, 8 octaves |

1. Select a preset. For an exact match, press **Learn** and play your lowest and highest keys in either order. The inclusive span can be **12–128 keys** within MIDI notes **0–127**.
2. Use **−12 / +12** to shift the range by an octave or **−1 / +1** to move it by a semitone. If you change the octave on the controller, use **Learn** again to match it.
3. Play a few notes to check that the right keys light up. Click **Apply** to save the range with your shared progress. **Cancel** keeps the previous setting.

The range changes the on-screen keyboard and practice prompts. Notes sent to the instrument, recorded notes and playback keep their original pitches. Drum mappings stay the same. On a small keyboard, a warning appears if a particular bass and chord combination or two-hand shape cannot fit.

## Course and controls

- **Next** advances through 1,087 lessons across 42 levels. The upper arrows change the level. **Path** marks your current lesson in yellow. Points unlock new levels. **Drills** opens at 100 points and gives a different task on each run.
- **Synth and effect lessons** check the parameters in Live. Adjust them with the mouse or your own mappings. K1–K8 refer to the optional SMK-37 script. Save any sound you want to keep before a lesson asks you to replace an instrument.
- **Melodies** shows the current key in blue, marks the next key with a bar and shows note lengths on the ribbon. **Listen** plays the tune from the lesson card or two bars from your current position inside the lesson. Press a key to stop playback.
- **Your melody** uses a Live MIDI clip. Drag the file onto the trainer’s track, select the clip and open **From clip: part 1**. The trainer takes the upper voice and divides it into up to eight parts of four bars or more, plus a lesson for the full clip. Each lesson takes at most 200 notes. A single melody works best.
- **Sequencer, composition and Masters at work** use the MIDI clip open in the note editor or look for clips on the trainer’s track.
- **Optional drum lessons** use a MIDI track with **SMK Trainer → Drum Rack**. Route the drum input to that track and play the requested pad notes. Keep a copy of the trainer on the keys track to share progress. If keys and pads share a port, separate their channels according to your controller’s settings.

### Choosing a composition

Press the vertical **Song study** button to the right of the animation, then **Library**. Choose a section and an artist or game, then click a song. Scroll the column under the pointer with the wheel. Use the **RU** or **EN** on-screen keyboard to search for part of a title or artist name. **Reset all** clears the search and filters.

The arrows beside the song number step through the entire library. Press **Back** to close the library and again to return to your previous mode.

Press **Load MIDI** and choose a `.mid` or `.midi` file to add your own tune. The trainer chooses a melodic track and opens its card. Imported cards stay in your local catalogue after a restart.

Drag the orange brackets on the note ribbon to set excerpt boundaries on the grid, including in empty bars. Zoom in with the wheel to reveal finer beat subdivisions. Drag the ribbon between the brackets to scroll. **Start** takes you through the selected notes. **Excerpt** and **Full** begin at the first sounding note of the selection or the entire tune. They keep any rests after the first note.

Check **Loop** to return to the first note after you play the last note of the excerpt. With **Loop** checked, **Excerpt** repeats at the interval set by the brackets. **Stop** stops the audio and leaves **Loop** checked for practice.

The Tetris card includes the folk tune *Korobeiniki*. The other 12 original cards use your own library or a matching Live clip. The download contains no personal MIDI collection.

#### Local library for the 12 named cards

To fill these cards in one batch, use the included Python script. In the extracted ZIP folder, create `.personal-midi` alongside `trainer` and put your `.mid` or `.midi` files there. Use the filenames below. Open PowerShell in the extracted folder and replace the output directory in the second command with the location of your installed `SMK Trainer.amxd`.

```powershell
py trainer/import_compositions.py .personal-midi --list
py trainer/import_compositions.py .personal-midi --output "D:/SMK Trainer/smk_compositions.json"
```

The first command lists the tracks, MIDI channels and the part chosen for each melody. To use a different part, add an option such as `--select omen=3:2` to the second command for track 3, channel 2. Numbers start at 1 and include the conductor track if present. Each build replaces the JSON with a library of all recognised files in the input folder. Your MIDI files and library stay on your computer.

To keep the JSON elsewhere, create `smk_compositions_path.txt` beside the device and put the full path to the JSON on the first line, without quotes. Leave Song study and open it again to load the library.

| Song card | Your MIDI filename |
|---|---|
| Mario: Ground Theme | `mario.mid` |
| DOOM: At Doom's Gate | `doom.mid` |
| Duke Nukem 3D: Grabbag | `duke-nukem.mid` |
| The Prodigy: Firestarter | `firestarter.mid` |
| The Prodigy: Omen | `omen.mid` |
| Space: Magic Fly | `magic-fly.mid` |
| Space: Just Blue | `just-blue.mid` |
| JMJ: Pop Corn | `pop-corn.mid` |
| JMJ: Magnetic Fields Pt. 2 | `magnetic-fields.mid` |
| Space: Symphony | `symphony.mid` |
| Vangelis: Pulstar | `pulstar.mid` |
| Artemyev: Space Melody | `space-melody.mid` |

#### Playing from a Live clip

If the chosen song is missing from your library, drag the MIDI onto a track in Live. Choose the clip with the melody and give it the piece title (`Magic Fly`) or the full card title (`Space: Magic Fly`). Select that clip and press **Start** on its card. The trainer takes the upper voice of the selected clip.

The clip name `Magnetic Fields Part 2` also matches the second Jarre lesson. *Pop Corn* is Jarre’s version of Gershon Kingsley’s piece. *Space Melody* uses Artemyev’s theme from the film *Siberiade*.

#### Adding a MIDI collection

Create a folder called `smk_catalog` next to `smk_compositions.json`, or next to the device if you use the default location. Put `.mid` files and an `index.json` list in it. For a file called `my-song.mid`, the list might look like this.

```json
[{"id":"my-song","category":"My tunes","artist":"Game","name":"Main Theme","aliases":"Opening"}]
```

Use the filename without `.mid` for `id`. Use up to 80 lowercase ASCII letters, digits, hyphens and underscores, starting with a letter or digit. Give every song a unique ID and keep it when changing the display name so progress carries over. The optional `aliases` field adds alternative search terms. You can add English labels with `categoryEn`, `artistEn` and `nameEn`.

To list the same song under both its artist and its game, add `"alsoIn":{"category":"Games","artist":"Game title"}` to the song entry. Both listings open the same card and share progress. The song appears once in the full list.

Leave Song study and open it again. The new cards appear after the first 13. The trainer reads each MIDI when you choose its card. The files stay on your computer.

### Free Play

Press **Free Play**. Use the upper arrows to change style, the lower arrows to change mode and the outer ring of the chord wheel to set the tonic. **Scale** and **Chord** play examples. **Lessons** takes you back to the course.

The coach’s task appears on the right, with orange highlights on the target keys. Click the task for an explanation. The tip on the left responds to your playing or the Live Set. Hover to hold it still or click for another tip. The trainer uses devices, track names and clip notes to infer each track’s role. Rename a track if its role is wrong.

A steady run earns points. Cacophony costs five points and one more per subsequent hit until it ends. Your score stays at or above the threshold of your highest unlocked level. On a Drum Rack track, pad hits count towards rhythm in Free Play.

## Multiple tracks and local files

Live shows the devices of the selected track. Copy SMK Trainer to other MIDI tracks to see it there. Keep a copy on the track receiving notes. Copies share the lesson, step, style, keyboard range and points. To include the device on new tracks, right-click the track header and choose **Save as Default MIDI Track**.

The trainer saves progress in `smk_trainer_progress.json` beside the device. To start over, close Live and move this file to a backup folder. **Load MIDI** saves imported melodies in `smk_imported_midis.jsonl` in the local library folder, which defaults to the device folder. Keep personal MIDI files, these data files and `smk_catalog` private when sharing the plug-in.

## Optional SMK-37 kit

[Download smk37-kit-0.14.0.zip](https://github.com/yukurguz/void-to-rockstar/releases/download/v0.14.0/smk37-kit-0.14.0.zip) for the M-Vave SMK-37 Elite mappings or the Windows Bluetooth bridge. The kit already includes the same SMK Trainer. Follow [First setup](#first-setup) for its two device files.

### USB or Bluetooth

With USB, use the keyboard’s own port in the instructions below. For Bluetooth on Windows, follow the [Bluetooth guide](https://github.com/yukurguz/void-to-rockstar/blob/v0.14.0/SMK-37-Bluetooth-MIDI.en.md), also in the kit. This sets up a loopMIDI port named `SMK-37 BT`.

Before launching Live over Bluetooth, turn on the keyboard and run `start-bridge.cmd` from `Bluetooth Bridge`. The script checks loopMIDI, MIDIberry and an incoming note. Run `start-bridge.cmd -Shortcut` for a desktop shortcut or `start-bridge.cmd -Install` for automatic startup at Windows sign-in.

### Controller script and channels

1. Copy `SMK37` from `SMK37 Remote Script` into `User Library/Remote Scripts/`. Create the directory if needed. Restart Live.
2. In **Settings → Link, Tempo & MIDI**, use a free row. Set **Control Surface** to `SMK37`, **Input** to the keyboard’s port and **Output** to `None`.
3. Enable **Track** and **Remote** for that input. Disable **Sync** and **MPE**. For the virtual `SMK-37 BT` output, leave every option off to prevent feedback through loopMIDI.
4. **Only with this script**, set **MIDI From** to that port and **Ch. 4** for keys and wheels. For pads on the Drum Rack track, use the same port and **Ch. 9**. Set **Monitor** to **In** on both tracks to hear both at once.
5. Click the instrument or effect title bar to control its parameters with **K1–K8**. Faders 1–4 control the volume of tracks 1–4.

## Troubleshooting

| Symptom | What to check |
|---|---|
| The trainer stays blank | Put the release copy of `smk_trainer.js` beside `SMK Trainer.amxd`. If the panel is cropped after an update, drag in a fresh copy from Live’s browser. |
| The trainer does not see any notes | Enable **Track** for the input, select the correct **MIDI From** port and **All Channels**, then use **Monitor In** or **Auto** with **Arm**. Only the optional SMK-37 script setup uses the split above. |
| Keys light up but there is no sound | Load an instrument after SMK Trainer on the same MIDI track. Check the track’s audio output. |
| The wrong keys light up | Press **Learn**, play the two outer keys and click **Apply**. Check the controller’s octave and transpose buttons. |
| Switching tracks hides incoming notes | Put the same version of SMK Trainer on the input track and the selected track. Check the version on each panel. |
| A clip or control step does not advance | Open the intended MIDI clip in the note editor or check that the device is on the trainer’s track. Press **Done** if you have completed the step. |
| A song card has no melody | Open a matching MIDI clip or check your local library. For a custom collection, match the `id` in `index.json` to the filename without `.mid`. |
| SMK-37 only — Input shows `None` after restarting | Run `start-bridge.cmd` if using Bluetooth, then reselect the input port. |
| SMK-37 only — the script is missing or the controls differ | Check `User Library/Remote Scripts/SMK37/` and restart Live. Firmware may use different MIDI numbers. See the constants and `ENCODER_LOW_VALUE_INCREASES` in `SMK37.py`. |
