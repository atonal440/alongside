---
tags: [android]
---

# Android app

`app/` is a native Android client: Kotlin, Jetpack Compose for the app and Glance for home-screen
widgets. It talks to the same worker as the PWA, keeps a copy of the workspace on the phone, and
queues every write so it works offline. The look comes from the "Alongside for Android" design
canvas: ink on lavender, peach for the primary action, lime for done, Figtree and Bricolage
Grotesque (bundled under `res/font/`, OFL).

## Running it

Open `app/` in Android Studio, or build from the command line with Android Studio's bundled JDK:

```sh
cd app
./gradlew :app:assembleDebug        # APK in app/build/outputs/apk/debug/
./gradlew :app:testDebugUnitTest    # JVM unit tests
```

Signed release builds and Obtainium updates are handled by GitHub Actions; see
[Android releases & Obtainium](releases.md).

`minSdk` is 26 (for `java.time`), `targetSdk`/`compileSdk` 37.

On first launch the app asks for a server address and access token (the worker's `AUTH_TOKEN`),
or offers sample data to look around without a server. The address is normalized before it is
saved (`https://` is assumed when no scheme is given) and rejected if it isn't an http(s) URL.
Cleartext HTTP is allowed only to `10.0.2.2`, `localhost` and `127.0.0.1`
(`res/xml/network_security_config.xml`), for a worker running on your computer. If the emulator
can't reach `10.0.2.2`, `adb reverse tcp:8787 tcp:8787` and `http://127.0.0.1:8787` is a reliable
alternative. The token lives in app-private SharedPreferences and is excluded from cloud backup
and device transfer.

## Screens and widgets

- **Tasks**: greeting, a one-line summary, search, quick views (Ready, Focus, Due soon, Waiting,
  Someday), the Focus section above Ready now, and folded Napping / Waiting groups. What is on show is always a
  [`TaskQuery`](../shared/task-query.md), run by `Board.find`, so the phone, the web app and Claude find the same tasks.
  The filter sheet (`FilterScreens.kt`) edits every field of one that has a control: Show me, When, Project, Kind, Priority, an
  upper limit on the estimate, any of some tags and Order by. The rest (leaving out projects or tags, asking for all of some
  tags, grouping) are kept as they are. The list opens on Ready; with nothing chosen under Show me it is everything unfinished.
  A subtask is a row of its own when the query asks about a date, tag, priority, estimate or text, when its task is finished, or when
  its status or kind was asked for and its task was not found.
  A task with unfinished steps can't be finished, so its row has no check. Under its title is a carousel of its steps (`StepCarousel`):
  the current step, the first unfinished one, has the check and fills most of the width, the others are a swipe away, and finishing it
  brings up the next. A step with unfinished steps of its own shows how many are done, and a tap opens it. Once every step is done the
  task has its check back. `TaskFacts.currentStep` decides this for the lists, the detail screen and the widgets.
  The menu opens **Tags** (`TagsScreen.kt`), where tags are made, renamed and deleted.
- **Saved filters**: "Save as…" in the filter sheet names what is chosen. Saved filters follow the quick views in the chip row and
  sync with the web app. An open one has a card saying what it asks. Searching or picking something else changes it on this phone
  only, until Save changes or Discard, and a quick view leaves it as it was. The pencil renames, moves or deletes it. One that names a deleted
  project or tag says so and offers to remove it, and one from a newer app is listed by name and asks for an update. Deleting a
  project or tag first names the filters that use it. The rules are in `domain/Filters.kt`, like the web app's
  `domain/filters.ts`.
- **Task detail**: kickoff note with the next subtask, Markdown notes parsed with `org.jetbrains:markdown-jvm` (clickable links, lists, and link chips), carry-forward note, subtasks (added one after another, put in order, or made tasks of their own), task connections (Waiting on, Unlocks, Related), schedule/activity details, Mark done (Step 2 done while there are unfinished steps, with a ring beside the title for how many are done) / Reopen / Nap until / Wake, and full task editing (`EditTaskScreen`, supporting title, kind, project, priority, estimate, tags, kickoff, notes with live Markdown preview, carry-forward note, dates, and links). The editor keeps its draft when a sync removes the task it is editing: a notice says so and Save is off, so the text can still be copied.
- **Projects**: open projects as a tree, a card for each at the top with its subprojects nested inside, each with its facts (open, overdue, undated, next date, counted over everything under it); then the Inbox and archived projects. Opening one shows its page (`ProjectScreens.kt`): where it sits, its facts, its subprojects and routines, and its unfinished tasks grouped by subproject. From there a project is renamed, moved, reordered, given a subproject, archived, reopened or deleted, and New task files into it. The rules are in `domain/Projects.kt`, the same as the PWA's. What archiving hides is left out of `Board.facts`, so lists, counts and widgets skip it; the page of an archived project still shows everything in it. The Inbox has no page and opens the task list filtered to it.
- **Routines**: repeating series (duties) soonest first. Tapping a series opens its sheet (`SeriesSheet.kt`): title, notes, kind, catch-up, priority, estimate and tags, Pause / Resume, End, and for the next occurrence *Skip this one*, *Skip until…*, *Do it early* and *Undo*. The phone does not expand rules, so after a skip the next date shows once the server has answered, and a repeat the server has not seen yet offers none of these. Nor can it tell that a repeat with an end is on its last one: skipping that is refused by the server and lands in review. A task made from a series opens the same sheet under "Edit repeat", and "Skip this one" in its menu lets go of the task without touching the series (`domain/SkipOccurrence.kt`).
- **Widgets**: *Ready now* (resizable; at 4×2 a header with a New task button over as many task
  cards as fit, and taller sizes split into "Focus & today" (or "Today") and "Up next", above a dock
  showing today's progress and an Add button, which stays even when nothing is ready), *Focus*
  (resizable from 2×2: the focused task, or the next one up, with its date or project and a
  Complete button; wider or taller sizes add the kickoff note and a steps count, and long text is
  cut short before it can push the button out) and *Today* (2×2 wavy progress ring of what's left
  today, closed only once a day with tasks is all done). Rows complete tasks in place; tapping
  elsewhere opens the app. Widgets use the app's palette and light/dark mode (see `docs/appearance.md`).

To add a widget, long-press the home screen, choose Widgets, and find Alongside.

## How data flows

```
Compose UI / widgets ──► Repository ──► SyncEngine ──► command queue (sync_state.json)
        ▲                                   │ flush in order, then pull
        │                                   ▼
   Board (derived)  ◄── canonical + queue ◄── worker /api/v2 (changes, sync/snapshot, sync/delta)
```

`data/Repository.kt` is the single source of truth for both the app and the widgets, and a thin
wrapper over `data/sync/SyncEngine.kt`, which is a port of the PWA's sync engine; see
[Android sync](sync.md) for the design.

- **Reads** come from the canonical workspace (the server's last committed state, kept current by
  snapshot and delta pulls) with the unconfirmed commands replayed on top. `domain/TaskLogic.kt`
  turns that into a `Board`: each top-level task's bucket (ready, focused, napping, someday,
  waiting, done), date labels and sort order. The board is rebuilt on every change and once a
  minute, so naps and focus expire on screen without a sync.
- **Writes** are guarded v2 commands. Each is queued with the revision it was made against and shown
  at once; the queue is sent in order. A network or server error leaves it queued and stops the
  flush; a refusal moves it to Settings → Review instead of losing it, where each
  change is set against what is there now ([refused changes](sync.md)). A change made on another device meanwhile is reported as a conflict, not overwritten.
- **Creating and completing** mint their ids on the phone (the task and command ids), so a retry
  after a lost response replays the original result
  ([stable creation](../shared/reliable-creation.md), [reliable completion](../shared/reliable-completion.md)).
- **Switching** server, token or sample mode resets the engine and clears the queue; in-flight work
  from the old source checks a generation counter and discards its results.
- **Widgets** render from the same state and sync in the background when the last pull is more than
  15 minutes old or writes are waiting.

- **Wire models** in `data/Models.kt` use `@Serializable` enums for status, kind, defer, catch-up, and link types, `StrictBooleanSerializer` for `due_all_day`, and `FiniteDoubleSerializer` for `position`, verified against `shared/wire-row-parity-cases.json` in both TypeScript and Kotlin (`WireRowParityTest`).

Files are written through a temp file and rename.

## Quick add with the on-device model (experiment)

New task (`ui/screens/QuickAddSheet.kt`) is a single-sheet composer opened from the `+` button in
the floating navigation dock. Typing a phrase into the **SAY IT YOUR WAY** card runs two stages on
the phone:

1. `domain/QuickAddParser.kt` is a deterministic parser for dates, times of day and repeats ("tomorrow at 5pm", "every other thursday", "the 1st and 15th of every month"). It resolves against the phone's local clock into a local date, an optional local time and an RRULE, and cuts those phrases out of the text. Vague phrases ("morning", "next week", "at 5") set `approx` and the sheet notes the guess. Its parity spec is `shared/quickadd/quickadd-parse-cases.json`.
2. `data/ai/OnDeviceQuickAdd.kt` sends what is left to Gemini Nano through the ML Kit GenAI Prompt API (AICore) and reads title, notes and kind (action or plan) from a JSON reply (retrying once on unparseable output). If the model is missing, downloading or unsupported, the sheet surfaces status/download controls while the local parser still fills date, time and repeat.

### The composer

Editable state lives in pure immutable `domain/QuickAddDraft.kt` (covered by `QuickAddDraftTest`):

- **Title & kind**: editable title field with Action/Plan chips; `QuickAddDraft.applyModel` merges Nano's suggestion without overwriting any field edited while the model was running.
- **Schedule**: quick-day chips (`Today`, `Tomorrow`, `Weekend`, `Next week`), full date/time pickers (`DatePickerModal`, `TimePickerModal`), or a read-only repeat badge when a recurrence rule was parsed (`approx` hint shown when guessed).
- **Project**: `ProjectField` shows the project's path and opens a list of them all, with "New project" at the end. It is pre-filled when launched from a project's page or a list filtered to one.
- **Optional sections**: toggle chips reveal `+ Notes`, `+ Kickoff`, `+ Opens` (`availableFrom` date picker), and `+ Waiting on` (open-task blocker search, hidden when creating a repeating series).
- **Save / Add another**: queues writes immediately (`Intent.Create` carries `title`, `notes`, `taskType`, `projectId`, `kickoffNote`, `availableFrom`, and `waitingOn` blocker links together). "Add another" shows an `"Added …"` banner with **Undo** for tasks and keeps the composer open. Dismissing with unsaved edits asks to save, keep editing, or discard.

A time makes the due date a local instant (not all-day). A sentence with a repeat creates a duty (`duty.create`, see `docs/worker/duties.md`) rather than a task: the parsed date and time anchor its first occurrence, a time repeats at that clock time in the phone's zone, and no time creates an all-day series; the kickoff note carries onto the series while `Opens` and `Waiting on` stay task-only. The worker materializes each occurrence only once it comes due. End dates (`UNTIL`, `COUNT`) are not parsed yet. The prompt lab that picked the model prompt is in `scripts/llm-lab/`.

## Sharing to Alongside

Alongside is in the Android share menu for text and links (`ShareActivity`). It opens the new-task sheet filled in, with the
keyboard down so it can be saved at once, and saving or closing returns to the app that shared.
`domain/SharedText.kt` (`sharedDraft`) decides what goes where: a page's name is the title and its address the notes;
without a name the title is the first line that has words, or the address itself. The notes keep whatever the title leaves
out, links always. Dates in shared text are not read, since a headline's "Friday" is rarely when to do it, but the sheet's
"Say it your way" field still works, and adds to what was shared instead of replacing it. Pictures and files are not offered, because tasks have no attachments. Before the app
is set up, sharing opens it instead.

## Reminder alarms

`reminders/`: after each sync, including the one that follows a change made on the phone, the app asks the worker which reminders fire in the next week and
sets an exact alarm for each, so they ring with the app closed and the phone offline; the
notification has Done and Snooze 10 min. Alarms come back after a reboot, and a half-hourly
wake-up picks up reminders made elsewhere while the app is closed. Details in
[docs/worker/reminders.md](../worker/reminders.md).

## Out of scope for now

- A series' schedule and project can't be edited (the worker fixes the schedule; end the series and start another). Series made on other devices appear, and can be paused, resumed, ended and have their template edited.
- The Ready now widget has no chips: Glance can't scroll horizontally.

## Repeats with steps

A series can bring steps with each occurrence ([sets](../worker/duties.md#sets)). `StepsEditor` edits them in the series sheet and
in New task once it has a repeat: a day earlier or later at a time, or no day. *Make this repeat* in a task's menu opens New task
filled in from it (`repeatDraft`), with a few rhythms to pick from. The phone can't work out dates for every rule, so for any other one,
typed as a phrase, it warns when the first date is not after the task's own. *Use these steps from now on* shows under a task's subtasks
when they differ from its series'. The rules are in `domain/DutySet.kt`, held to the PWA's by the shared sync cases.
