# Hard problems

Eight screens that are hard to model, each for a different reason. Every problem is written four ways behind the same interface: plain TypeScript, XState 5, the beta of XState 6 and fsm. One set of rules judges all four.

The cases come from invented scenarios. The rules below state the intended behavior.

| Problem                 | What makes it hard                                                       |
| ----------------------- | ------------------------------------------------------------------------ |
| [Downloads](#downloads) | A changing set of children, each with its own request and progress       |
| [Meeting](#meeting)     | Work that depends on two independent facts, such as camera on and online |
| [Preview](#preview)     | Replacing something only once its successor is ready                     |
| [Exam](#exam)           | Nested deadlines that an overlay must not reset                          |
| [Workspace](#workspace) | Several votes on one decision, with a forced deadline                    |
| [Session](#session)     | Returning to the exact place after an interruption, for one person only  |
| [Trip](#trip)           | Work that succeeds after it was cancelled and must be undone             |
| [Pipeline](#pipeline)   | Steps discovered while running                                           |

## Run

Build the library first with `pnpm build`.

- `node benchmarks/problems/verify.mjs fsm 1000` plays 1,000 random schedules per problem against the rules. Replace `fsm` with `plain`, `xstate` or `xstate6`.
- `node benchmarks/problems/measure.mjs results.json` measures every solution: mistakes caught, tokens, bundle size, type instantiations and speed.
- `node benchmarks/problems/speed.mjs pipeline` measures the speed of one problem. Add the path of another built checkout to compare its library with this one.

The [report on each pull request](../../docs/development.md#read-the-report-on-a-pull-request) runs the fsm solutions on the library before and after the change.

In XState 6.0.0-beta.15, a finished `enq.subscribeTo` stays registered and slows every later step. This inflates the XState 6 times of Workspace, Trip and Pipeline.

## Downloads

A shelf of file transfers. Files can be added and removed at any time.

- Adding a file starts one request from byte zero. Adding it twice changes nothing.
- Progress adds to that file's byte count.
- Pausing aborts the request and keeps the bytes. Resuming a paused or failed file starts a new request from the current count.
- An aborted request can still report progress or finish. Neither may change the shelf.
- Removing a file aborts its request. Pausing all pauses every running file.

## Meeting

A participant joins with the microphone on, the camera off and nothing shared.

- While online, exactly the active tracks are published, each through its own publication. Changing one track leaves the others' publications running.
- Going offline ends every publication and changes nothing locally. Coming back publishes whatever is active by then, including a screen picked while offline.
- Sharing opens a picker. Choosing a screen shares it. Dismissing the picker changes nothing else. Sharing again does nothing while the picker is open or a screen is shared.
- Stopping the share also closes an open picker.
- Recording runs until stopped, through any network change.

## Preview

A site editor serves one revision while it builds newer ones. Each build is a process that reports ready, and can crash at any time.

- The current revision keeps serving until a newer one is ready.
- When a revision is ready, it becomes current. The previous one and every older build stop. Newer builds continue.
- The screen shows the new revision before the old process is told to stop.
- A crashed build is dropped and reported. The current revision keeps serving. If the current one crashes, nothing is served.
- Starting a build clears the last error.

## Exam

A 30-minute exam: reading, listening, writing. Listening lasts at most five minutes and has an audio screen, then a question screen.

- The end of the audio opens the questions and keeps the time left in the section.
- After five minutes, listening moves on to writing, whichever screen is open.
- Instructions can cover any screen. Neither clock stops, and the audio keeps playing. Closing them shows whatever screen the exam has reached.
- Answers count on the reading, question and writing screens, and never under the instructions.
- The exam submits itself at 30 minutes with the answers given so far, and can be submitted by hand from writing.

## Workspace

A desktop app asks each window whether it can close before quitting.

- Quitting asks every open window once and starts a ten-second limit. A window that is still answering an earlier quit is not asked again.
- A window that agrees closes at once, even if the quit was abandoned in the meantime.
- A window that refuses, or fails to answer, abandons the quit. The other windows keep answering.
- When the last window closes during a quit, the app exits. Quitting with no windows exits at once.
- At the limit, the app kills the remaining windows, stops waiting for them and exits.
- New windows can open only while the app is not quitting.

## Session

A form keeps drafts. The session can expire on any screen, and signing in again can require a code.

- Expiry opens the password screen and remembers the place.
- A password request can be answered with "code needed". A wrong code, or a failed request, stays on its screen.
- A second submission replaces the first. The first answer no longer counts.
- The same person returns to the same field with their draft. Another person starts at the project list and never sees the first one's drafts.
- Drafts belong to one person, project and field, and last through a sign-out.
- Cancelling returns to the project list as the previous person and forgets the place.

## Trip

A trip needs a train, a hotel and a rental, reserved in parallel. A provider can accept after the page stops waiting.

- When all three are confirmed, the trip is booked.
- If one fails, or the user cancels, every confirmed reservation is released once. A reservation confirmed later is released as well.
- The trip is cancelled only when every provider has answered and every release is confirmed.
- A failed release keeps its reservation listed until a retry releases it.
- A cancelled trip can be booked again.

## Pipeline

A release pipeline starts with two jobs, compile and discover. Discovery returns the platforms to test.

- Each platform gets a test, which needs compile. Excluded platforms are skipped, and a skipped test counts as satisfied.
- Packaging needs compile, discover and every test, including tests that did not exist when the pipeline started.
- A failed job blocks only the jobs that need it. The rest keep running.
- Retrying a failed job runs it again and leaves other jobs alone.
