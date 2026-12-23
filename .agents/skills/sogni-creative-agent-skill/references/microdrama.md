# Sogni Microdrama

Use the requested stage. A premise request gets writing. A Studio project can be an unfilmed plan. A request to see a video needs actual motion and sound. Respect explicit choices and review pauses. Continue authorized production through the handoff.

## Start with the last decision

- For a returning film, open the latest project notes and verdicts first. Keep the original footage and approved choices. Change only what the revision needs. Record the latest cut ID, its source sheet or Studio export, and the exact requested change. When Studio has newer edits, reopen that ZIP. Keep the JSON sheet and originals beside the cut for future rebuilds. Give each revision a distinct ID.
- Read `~/.config/sogni/lessons.md` once if available. Keep audience preferences and project details local. Record a new reusable lesson without names, private prompts or media. Share externally only with permission.
- When exploring, vary the premise, rhythm, point of view and visual mechanism. For each contender write the exact opening, what the viewer assumes, the visible event that changes it and the final line or image. Compare the ideas side by side.
- Time the dialogue aloud. Put each pause or reaction in the shot that earns it. For a loop, check the actual join in picture and sound over repeated playback. Label a narrative reset honestly.

<!-- studio:storytelling:start -->
## Earn the ending

Preserve the creator’s premise, tone, exact lines, chosen ending and scope of revision. Stage a supplied script faithfully. Invent only what the creator leaves open.

When writing a new story, work back from the last line or image. Consider two endings. Choose the one that could happen only to these characters in this situation. If the same punchline works after swapping the props, make the joke more specific. Keep the title spoiler-free.

1. **Beginning.** What do I want to find out? Show a desire, expectation or rule and why the outcome matters.
2. **Middle.** What choice, obstacle or discovery changes what I expect? A new angle or a bigger effect alone leaves the question where it started.
3. **End.** What exact action, line or reaction answers that question? Leave time to feel it. A cliffhanger still owes us a consequence in this episode. For a seamless loop, match the opening picture and sound at the join.

Try cutting the last beat. If the audience loses only a pretty picture, rewrite. If the opening gives away the whole joke, find a second surprise.

## Stage the action

Show a physical gag before contact, through contact and after. Keep the decisive action in frame. The audience should understand the cause and result without notes.

Give each line one unmistakable speaker. Keep other mouths still. Budget roughly two English words per speaking second for new dialogue. Leave time for the action, pauses and a final reaction. Trim invented chatter before crowding the performance.
<!-- studio:storytelling:end -->

When reviewing, ask why the ending is funny, moving, satisfying or worth seeing again. A loop can turn the opening into the answer. In *Emergency Contact*, the goose is funny on sight. “He picked up” tells us what the husband failed to do. A second shot of the goose would miss the point.

Screen the actual cut once without a pitch, explanatory title or notes. Where did your expectation change? What landed, and at what time? Check whether the viewer can see or hear the cause and result. Understanding the action and caring about the outcome are separate judgments. Reject an empty premise. Rework missing evidence or timing. Keep technique tests out of the finished lineup. Label a self-review honestly and never invent audience reactions.

## Build the cut

Write a shot sheet using [the Studio handoff](microdrama-handoff.md) and [an original example](microdrama-example.json). For a project, use [the local packer](microdrama-studio.py) to check the sheet and create a new `.studio.zip`. Track framing, the speaker, quoted words, the physical state before and after a gag, sound cues and the intended cut. Keep the full source and its handles. For recurring characters use the same original photos, voice references when authorized, and a brief recap of what changed.

For generation use the installed **Sogni Creative Agent** skill and its current CLI, model guide and billing workflow. Check `prompt-guide` for the exact model and input mode before writing a generation prompt. Use the host launcher from the calling skill. If it is absent, writing and local project assembly still work. Check the exact model, size, source duration, audio and price before rendering. A positive review does not authorize a paid job, public showcase or post. Preserve the requested settings. Never silently switch models, spend credits, repeat a successful submission or restart a pending job.

- Start with the hardest interaction. For a physical gag, verify the object is attached before it comes loose, the tool contacts it, and the next angle preserves scale and the resulting gap. A sound effect cannot supply missing action.
- Match original sharp references to the frame. Use context images for identity, explicit speakers and quoted dialogue. Check a storyboard as a sequence of changing beats. Hold finished shots while correcting a failed angle.
- Store the exact prompts, input roles, model ID, settings, reported seed, timestamps, cost and untrimmed originals privately. Keep credentials, private URLs and billing receipts outside the project ZIP.

## Screen and revise

When a creator wants to judge pacing before a render, use the optional speech budget and `--board` in the handoff. It creates an offline timed text plan. For competing drafts, compare what a first-time viewer understands with what the editor can stage in the allotted frames. If they disagree, show the specific tradeoff and keep the creator's choices intact.

Listen beyond both ends of each line. A performer can speak a casting direction or start moving their mouth during another voice. Preserve the original and set the trim to the clean interval. Use approved frame ranges and source hashes when the review specifies them. For a targeted revision from a current JSON sheet, run the packer with `--against` and allow only the requested fields. Check the changed fields and the actual playback before returning it.

Treat a packer pass as a file check. Review each unfilled shot, still, capped rerender and replacement audio gap with the intended cut. Use Sogni’s media tools to inspect the complete source and edit. Use the packaged builder for Studio archives. Check at least 24 native frames or 100% crops per take, all if shorter, plus both sides of every cut. Watch the decisive motion continuously. Listen all the way through by ear for speaker changes, clipped words, overlapping effects and timing. Check captions on a phone-sized view with sound off. Reopen the project and test an edit when Studio is available. Distinguish file validation from a tested Studio import.

Use the local review workflow when available. Include only new contenders in the queue. Keep a sound-on player, synchronized clean and captioned versions, original sources, settings, caveats and direct downloads together. Include mode, tier, dimensions, duration, steps, seed, elapsed time, worker temperature state and peak memory where applicable. Mark unavailable measurements unknown. Record **Keep**, **Rework** or **Reject** with the viewer’s own note against each cut. Recheck saved decisions after reload. Never count an agent’s impression as the viewer’s verdict.

For a finished screening include the actual MP4, captioned version, subtitle file and editable project as applicable. State what remains baked in, unfilmed or unverified. Keep private material local.
