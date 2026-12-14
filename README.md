# SMK Trainer for Ableton Live 12

**English** · [Русский](README.ru.md) · [Installation](INSTALL.en.md) · [Releases](https://github.com/yukurguz/void-to-rockstar/releases)

**[Download SMK Trainer 0.14.0 (.zip)](https://github.com/yukurguz/void-to-rockstar/releases/download/v0.14.0/smk-trainer-0.14.0.zip)**

SMK Trainer is a **Max for Live MIDI effect** from the **Void to Rockstar** project. Learn to play on your MIDI keyboard, practise your own songs and build a track in Live. The trainer highlights the next key, names the chords you play and gives feedback on your timing.

![Two-hand lesson, keyboard settings and Free Play in SMK Trainer](docs/keyboard.png)

## Play your first notes

You need **Ableton Live 12 with Max for Live** and a MIDI keyboard. Live Suite includes Max for Live. The SMK-37 controller script is optional.

1. Unzip the download. Copy `SMK Trainer.amxd` and `smk_trainer.js` from the `SMK Trainer` folder into `User Library/Presets/MIDI Effects/Max MIDI Effect/`. Keep both files together.
2. In **Settings → Link, Tempo & MIDI**, turn on **Track** for your keyboard’s input. On a MIDI track choose your keyboard under **MIDI From** and select **All Channels**. Set **Monitor** to **In**, or use **Auto** and enable **Arm**.
3. Put **SMK Trainer** before an instrument on that track. The instrument provides the sound.
4. Click the keyboard icon beside **RU / EN**. Pick a size or press **Learn** and play the two outermost keys in either order. Click **Apply**. Open **Where to start**, press **Start** and play any key.

The default is **37 keys**. Presets cover **12, 13, 25, 32, 37, 49, 61, 73, 76, 85, 88 and 97 keys**, including C-to-C layouts from one to eight octaves. **Learn** accepts any span from 12 to 128 keys within MIDI notes 0–127. The setting adjusts the display and practice prompts. Your notes, recordings and playback keep their original pitches.

Use the mouse to adjust synths and effects directly in Live. Drum lessons use a separate Drum Rack setup. See [keyboard ranges and setup](INSTALL.en.md#keyboard-range) and [troubleshooting](INSTALL.en.md#troubleshooting).

## Pick a way to practise

- **The course** has 1,087 lessons across 42 levels. Go from finding C to playing with both hands, shaping a synth sound, arranging scenes and exporting a track. The trainer checks notes in order and measures how evenly you play.
- **Free Play** offers 67 styles, 18 modes and 27 coaching tasks. Choose a tonic on the chord wheel, follow the orange keys and see how your playing changes the animated stage. The trainer also reads the current Live Set and suggests what to work on next.
- **Song study** opens from the course or Free Play at any score. In **Library**, browse by section, artist or game and search by title. You can add a whole MIDI collection alongside the original 13 cards. Tetris includes the folk tune *Korobeiniki*. The other 12 cards, including Mario, DOOM, The Prodigy, Space and Jean-Michel Jarre, play from your personal MIDI library or a matching clip selected in Live. [Choose a song or set up a local library](INSTALL.en.md#choosing-a-composition)
- **Load MIDI** opens a local `.mid` or `.midi` file. Set the orange brackets around a phrase and loop it. You can also learn the top line of a Live clip in **Your melody**.
- **RU / EN** switches the lessons, interface and tips between Russian and English. Copies of the trainer on different MIDI tracks share your progress.

[![SMK Trainer in action, from the first notes to the virtuoso rank](docs/smk-trainer-promo.gif)](docs/smk-trainer-promo.mp4)

[Watch the 37-second video with sound](docs/smk-trainer-promo.mp4) · Russian titles

<details>
<summary>Explore the course and Free Play</summary>

### Keys and rhythm

Short levels introduce a skill in 5–15 lessons. Longer levels develop it over 40 lessons. Practise intervals, inversions, bass and chords, scales, the circle of fifths, chromatic lines and polyphony. The trainer recognises 29 chord types. **Drills** gives you a fresh task each time you repeat one of its 14 lessons.

In **Melodies**, learn *Ode to Joy*, *Jingle Bells*, *In the Hall of the Mountain King*, *Für Elise* and the folk song *Korobeiniki* phrase by phrase. **Listen** plays the tune. The ribbon shows note lengths and a bar marks the next key.

### Sound and composition

- Build sounds with Drift, Analog, Operator, Wavetable, Meld, Electric, Collision, Tension and Simpler. Layer instruments in a Rack and try effects, sends, sidechain and automation.
- Use the piano roll, quantisation, Live 12 generators, loops and scenes. Learn how to build transitions, record an arrangement and export your song.
- Try 15 genre lessons and drum patterns. **Masters at work** explores the music of Globular, Soulacybin, Symbolico and The Algorithm in 40 lessons.
- Live API checks track devices, controls, tempo and the notes of the open clip. Press **Done** if a completed step has not registered.

### Free Play

Click the chord wheel to hear a chord. Colours on the wheel and keyboard distinguish chord tones, scale notes and notes outside the mode. The coach can ask for a motif, a cadence or a melody over a chord. Hover over a tip to keep it on screen.

Each style has its own stage and pair of dancers. They follow Live’s beat, your pulse or the style tempo. A steady run builds a combo. The highest ranks, Virtuoso and Legend, reward variety, accuracy and rhythm.

</details>

## Optional M-Vave SMK-37 Elite kit

[Download smk37-kit-0.14.0.zip](https://github.com/yukurguz/void-to-rockstar/releases/download/v0.14.0/smk37-kit-0.14.0.zip) if you also want the SMK-37 controls or Windows Bluetooth bridge. It includes the same SMK Trainer files. [Kit setup](INSTALL.en.md#optional-smk-37-kit)

- The [SMK37 Control Surface](ableton/SMK37) maps K1–K8 to the selected device, four faders to tracks 1–4 and 16 pads to Drum Rack. Only this setup uses **Ch. 4** for keys and wheels and **Ch. 9** for pads. The [mapping](ableton/SMK37/SMK37.py) comes from a Movetone unit and can vary with firmware.
- The [Windows bridge](bridge) checks the loopMIDI port, MIDIberry and incoming notes. Follow the [Bluetooth guide](SMK-37-Bluetooth-MIDI.en.md) for wireless use. USB works without the bridge.

## Development

[trainer/smk_trainer.js](trainer/smk_trainer.js) contains the lesson path, scoring and pixel graphics for Max’s `jsui` object (ES5). [build.py](trainer/build.py) bundles it with [MIDI import](trainer/midi_import.js), [sprite frames](trainer/sprites_data.js), [English strings](trainer/lang_en.js) and [translation rules](trainer/lang_en_rules.js). See [translations](trainer/lang), [sprite generation](trainer/export_sprites.mjs) and [Live device parameters](trainer/live_parameters.py).

Run the [lesson tests](trainer/test_trainer.js) in both languages and [render a preview](trainer/preview.mjs) with Node.js from the repository root in PowerShell.

```powershell
node trainer/test_trainer.js
$env:SMK_LANG = 'en'
node trainer/test_trainer.js
Remove-Item -LiteralPath Env:SMK_LANG
node trainer/preview.mjs preview.png 2
```

The Windows build uses Python and the installed Live **Max MIDI Effect** template. The first command installs the device in your User Library. The second packages both ZIPs in `dist/`.

```powershell
py trainer/build.py
py release.py 0.14.0
```

For an in-Live diagnostic, see [the probe instructions](README.ru.md#проверка-в-live) in Russian.

## Licence and credits

The project uses [PolyForm Noncommercial 1.0.0](LICENSE.md). See [commercial licensing](COMMERCIAL.md) for revenue-generating use. Animation frames use [pixelfx](https://github.com/patch-gg/pixelfx) under the MIT licence. See [third-party notices](THIRD_PARTY_NOTICES.md). The manufacturer’s MidiSuite software is distributed separately.
