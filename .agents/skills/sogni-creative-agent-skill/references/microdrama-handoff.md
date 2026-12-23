# Studio handoff

Work with a local UTF-8 JSON file. [Example](microdrama-example.json) is an original eleven-second emergency room skit with three planned shots. Copy it to the production folder and adapt it. Frames are on Studio’s 24 fps clock.

Save the example as `episode-01.json` in the production folder. Run the following there, replacing the first path with the folder containing this guide. The first command with `-c` checks without writing. The second builds a fresh archive. For a revision use a new filename such as `episode-01-v2.studio.zip`.

```sh
tools="/absolute/path/to/references"
python3 "$tools/microdrama-studio.py" episode-01.json -c
python3 "$tools/microdrama-studio.py" episode-01.json -o episode-01-v1.studio.zip
```

Python 3.9+ suffices for a plan. Packaging originals also requires FFprobe on the PATH or at `FFPROBE_PATH`. The script checks inputs and writes a fresh, uncompressed Studio ZIP. The JSON report lists frame boundaries, unfilled shots and selected stills. No network, sign-in, render or upload is involved. The report uses one-based shot numbers. `boundaries` includes the exclusive end. With a media project, read the checks below before delivery.

## Read the plan in a browser

Run `python3 "$tools/microdrama-studio.py" episode-01.json --board timing.html` for an offline text read-through. Open the file, press Play or jump between shots with the arrow keys. The board includes names, directions, any dialogue, camera notes and speech timing. Keep private scripts local. It embeds no footage or audio and needs no Studio login. Check the actual edit separately.

## With media

Here is a two-shot cut of a single original. The second angle has another selectable take. A WAV layer and two editable subtitle cues are optional.

```json
{
  "title": "The Check",
  "ratio": "9:16",
  "model": "ltx",
  "resolution": 1080,
  "shots": [
    {
      "name": "At the table",
      "direction": "The waiter leans in. He whispers, \"He's paying.\"",
      "frames": 60,
      "transition": {"kind": "dip", "frames": 6, "easing": "smooth"},
      "takes": [{"file": "master.mp4", "start": 0}]
    },
    {
      "name": "The regular",
      "direction": "Cut to a pigeon sliding a cent across the table.",
      "frames": 72,
      "takes": [{"file": "master.mp4", "start": 60}, {"file": "other.mp4", "start": 9}],
      "pick": 0
    }
  ],
  "tracks": [{"file": "diner.wav", "name": "Diner", "at": 0, "trim": 0, "volume": 0.3}],
  "captions": [[7, 47, "He’s paying."], [92, 124, "[coin scrapes]"]]
}
```

- **Film.** Supply `title` and an ordered, nonempty `shots` list. Optional `brief` and `look` preserve intent. Ratios are `9:16` by default, `16:9`, `1:1` or `21:9`. Use a shot’s `fit` of `contain` for the full picture (default) or `cover` for a deliberate crop.
- **Direction.** Each shot needs a `direction` string and positive integer `frames`. Optional `name`, `camera` and `still` (storyboard prompt) remain editable. Use for example `"opening": "portrait.png"` for a fixed opening image. For H3 Singularity V3 use `"model": "h3"` and `"references": ["portrait.png"]` with up to nine ordered subject photos, omitting `opening`.
- **Model.** Set `model` and `resolution` per film or override per shot. An explicit film resolution carries over even when the model changes. Override both for a different grid, for example `"model": "h3Standard", "resolution": 720`. Supported choices include `ltx` (the local plan default), `h3`, `h3Standard`, `happywan` (Prime), `happywan-uncensored` (Standard), `seedance` and `seedance-2-5-uncensored`. The script uses 1080 unless specified, or 720 for H3 Standard. Other models also allow 720. Seedance accepts 2160. These are editable future render settings. They neither resize a supplied take nor certify how it was made. Shot `audio` defaults to true for future renders. Playback volume is separate.
- **Takes.** Omit `takes` for an empty planned shot. A shot can carry one or more complete files. The index `pick` and the trim-in `start` both default to zero. Every take must cover that shot’s entire window. Start is inclusive, end exclusive. A clip from 8 through 31 uses start 8 and frames 24. A still starts at zero and holds. Reusing a path adds one original to Media. A flattened master cut at shot boundaries keeps effects and dialogue baked in. Use separate sources for independent replacement.
- **Timings.** Convert absolute boundaries onto the 24 fps grid first and subtract adjacent boundaries to avoid cumulative rounding. Model time is rounded up to cover the planned cut where supported. For an imported take beyond a model’s window, the current cut remains full and its generation control is capped. The report lists these shots in `rerender_would_shorten`. Split long scenes before generating replacements.
- **Transitions.** Omit for a straight cut. Add `transition` to the outgoing shot for `dip` or `crossfade` with at least two `frames` and optional `linear` or `smooth` easing. A five-frame fade uses the last two frames of that shot and the first three of the next. Transitions cannot overlap or follow the last shot. They preserve the timeline duration.
- **Sound.** Shot and track `volume` range from 0 to 1. Track `at` is the first timeline frame and `trim` the first source frame, both defaulting to zero. Each track plays to its end or the end of the film. Only set film-level `replace_audio` to true for a deliberate replacement mix that silences the underlying clips. Check `replacement_gaps` for uncovered `[start, end)` intervals in that case. Coverage excludes zero-volume tracks and cannot detect silence within a recording. Each caption is a nonoverlapping `[from, to, text]` in absolute frames. An SRT is attached to the whole-film mix for review and separate export.
- **Series.** Optionally add `"series": {"episode": 1, "cast": "Mira in a green jacket", "ending": "She kept the key.", "references": ["portrait.png"]}`. Reuse each returning picture in at least one shot’s opening or references. Studio carries forward only photos still in use. Names alone cannot preserve identity.
- **Files.** Paths are relative to the sheet and must remain in its folder tree. Use original H.264/AAC MP4, PNG or JPEG, and WAV for the easiest handoff. MOV, WebM, WebP, MP3 and M4A also require readable stream timing and browser codec support. Use a small, known-good browser-compatible clip to test a new codec before packaging a batch. The archive contains every listed original, alternate, media basename, prompt and caption. Never include unapproved files. Keep archives small enough for browser memory and classic ZIP. FFprobe decodes each distinct source and checks format and duration. Its result cannot guarantee browser playback. Check media playback separately.

## Optional checks before rendering

For one speaking turn, put the action in `direction` and add `speech` on that shot. Studio gets the named speaker and quoted line in the prompt. Write the words once. Use the usual direction text for overlapping dialogue or multiple turns.

```json
{"frames": 48, "direction": "Mira folds the receipt. Hold on the cashier.",
 "speech": {"speaker": "Mira", "line": "Keep the change.", "words_per_second": 2.5, "reserve": 12}}
```

Use the performer's measured `frames` instead of a rate when possible. Otherwise declare either `words_per_second` for whitespace-separated words or `characters_per_second` for letters and numbers. Rates are your estimates. Here 29 speech frames and 12 reserved for the reaction leave 7 spare. Check `speech_frames` and `speech_overruns` in the report. A negative spare count is a warning. The builder keeps the line and cut intact. Listen to the performance to decide what to change.

For a reviewed video take add `"approved": [24, 72]` on that take to keep its entire trim between source frames 24 and 71 inclusive. This still packages the full original. For any take you can also pin `sha256` to the 64-digit digest recorded when reviewing the original, for example with `shasum -a 256 master.mp4`. Keep those values fixed when revising the trim. Each alternate with a declared range or digest is checked, including unselected takes. The tool never infers approval.

## Return to a cut

Keep the shot sheet, its original folder tree, the last Studio export and a note of which version is newest. If the sheet is current, copy the JSON next to the original, change only the requested fields and run the checks again with a new archive name. To try a second take set `pick` to 1. Check downstream captions and music again after a timing change. The packer refuses to replace existing archives. If Studio contains newer edits, reopen that ZIP in Studio and export the revision there. The packer reads the production sheet. It cannot merge a Studio ZIP or its internal manifest back into the sheet.

For a narrow change, compare the new sheet against a separate copy of the previous JSON. This example allows only the selected take of shot two to change.

```sh
python3 "$tools/microdrama-studio.py" v2.json --against v1.json --allow 2.pick -c
python3 "$tools/microdrama-studio.py" v2.json --against v1.json --allow 2.pick -o v2.studio.zip
```

Shot numbers here start at 1. Repeat `--allow` for each requested field, such as `--allow title` or `--allow 2.direction`. Without any allowances the sheets must match. Check `changed_fields` for missing or extra edits. A field such as `2.takes` or `captions` covers its entire list. This comparison checks written values, including timing, speaker and dialogue, at the same shot positions. Use hashes to check file contents. Review insertions and deletions as new cuts. Newer Studio edits live in the exported ZIP.

## Open and verify

In [Sogni Video Studio](https://studio.sogni.ai/?editor=1), choose **Projects** → **Open ZIP** and select the `.studio.zip`. Guests can open, edit and export a film with their own footage. Sign in to generate new takes. Keep the archive private if it contains unpublished scripts or reference media.

For an empty shot, add a take in the editor or select the first empty shot and import in order with **Fill planned shots**. Verify names, directions, active takes, boundaries and the sound mix. Under **Sound** open the latest captions. Export the SRT separately. Edit, reload and export **Project ZIP**, then reopen the exported project. A video export needs a take on each shot. The initial archive omits an optional XML cut list. Studio generates it on project export when eligible.

This packer targets Studio project format v1, tested against the December 2026 editor. Recheck a small project before handing over a batch after an editor update.
