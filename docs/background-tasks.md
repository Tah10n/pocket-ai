# Background Tasks & Notifications

Pocket AI supports long-running model downloads and on-device generation while the app is backgrounded. The implementation is intentionally conservative because Android and iOS have strict background-execution rules.

Experimental [local speech](local-tts.md) has foreground-only synthesis/playback ownership. Backgrounding invalidates its request, waits for native drain and clears its temporary player/clip. It does not use the inference foreground service or resume speech when the app returns to the foreground. The Expo audio configuration disables background playback and recording.

Explicit audio recording also stays foreground-only. Backgrounding stops and finalizes an active
capture into an interrupted draft for explicit review; it cannot resume automatically. Cancelled
permission or preparation work cannot start capture later. Recorder, sample preview and speech
playback share one session and await confirmed native disposal before handoff. The C15 physical
Android API 34 recorder run passed background interruption/no-resume within its seven lifecycle
cases. TTS/reference acceptance remains unverified. The separate bounded C15 privacy audit
inspected 1,687 application records / 256,959 bytes with zero candidates; it covers only its
captured window and does not turn recorder cleanup into general privacy proof.

## Android

### Foreground service

On Android, Pocket AI relies on a foreground service (via `react-native-background-actions`) to keep the app process alive for:

- large model downloads (often multiple GB)
- longer on-device inference runs
- backend benchmark/autotune runs that temporarily reuse the inference background task

The service shows a persistent notification while work is active.

[Android foreground actions](../src/services/ForegroundActions.android.ts) use the native
`RNBackgroundActions` service in version 4.1.0. Each start has its own identifier.
The service promotes the notification before running its headless JavaScript task.
The app waits for the matching task before it reports success or stops a cancelled
start. If promotion goes unconfirmed for 15 seconds after dispatch, the app stops
the attempt and reports a degraded start. A late callback finishes only its own task.
This matters when a model download ends just before its decoder starts.

### Notification permission (Android 13+)

On Android 13+, `POST_NOTIFICATIONS` controls whether ordinary notifications and the foreground-service notification appear in the notification drawer. It is not a prerequisite for starting a foreground service. When the permission is denied, Android still exposes the running service in Task Manager.

Current behavior:

- Permission requests are always initiated from visible user-facing UI.
- Starting a download can request notification permission so progress and completion notices remain visible.
- Backend benchmark/autotune can show a warning that notification-drawer progress and completion alerts are hidden.
- Background-task startup does not silently request permissions on its own.
- The app attempts to start the user-initiated foreground service while its Activity is visible regardless of notification permission or channel state.
- Every tracked-work start returns a structured service outcome: `started`, `already_running`, `start_failed`, or a specific `skipped_*` state. Native failures expose only a privacy-safe category.
- Production work may remain tracked after a native start rejection, but the returned outcome is explicitly marked degraded. The isolated QA surface uses `requireServiceStart` and fails the native scenario on any degraded outcome.

### Background-actions notification channel

The persistent foreground-service notification is posted on the `RN_BACKGROUND_ACTIONS_CHANNEL` (owned by `react-native-background-actions`). Blocking this channel hides notification-drawer UI, but does not pre-emptively disable the service; Pocket AI attempts the native start and handles the platform result.

The generated manifest currently declares the `dataSync` service type. Downloads are a direct `dataSync` use case. Local inference and autotune are disclosed as user-initiated local processing in the Google Play foreground-service declaration and must be re-reviewed whenever target SDK or Play policy changes. Android 15 applies a shared six-hour-per-24-hour timeout to the app's `dataSync` services; Pocket AI stops the service when tracked work ends and must not promise unlimited background inference.

## iOS

iOS background execution time is limited. Pocket AI uses a background task (`UIApplication.beginBackgroundTask`) through `react-native-background-actions`, which typically grants a few minutes of execution time.

The app does not declare `UIBackgroundModes=processing`: it does not register or submit `BGTaskScheduler` processing tasks. Native configuration verification rejects that unsupported declaration after prebuild.

Expected behavior:

- downloads can pause and resume via existing `resumeData` support
- inference can be interrupted; partial output is preserved and the thread is marked as stopped

## Tap behavior

- Download notifications open the `Models` tab.
- Inference notifications open the `Chat` tab and re-select the relevant thread when possible.

## Code map

- `src/services/BackgroundTaskService.ts`: background-actions lifecycle and active task tracking
- `src/services/NotificationService.ts`: permission gating, local notifications, and navigation on tap
- `src/services/ModelDownloadManager.ts`: download lifecycle, network-aware pausing, and progress updates
- `src/hooks/useChatSession.ts`: inference lifecycle and interruption handling
- `src/hooks/useModelParametersSheetController.ts`: backend autotune flow, notification warning, and recovery actions

